import "server-only";
import { and, count, eq, gte, ne, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { aiUsage } from "@/db/schema";
import { env } from "@/lib/env";
import { localDay } from "@/lib/dates/today";
import { AppError } from "@/lib/errors";
import { webMetrics } from "@/lib/observability/metrics";
import { evaluateBudget, isHeavyFeature, monthStart } from "./budget";
import { estimateCostUsd } from "./pricing";
import { evaluateLimits, rateLimitMessage, type Limits } from "./limits";
import type { AIFeature, TokenUsage } from "./types";

export function getLimits(): Limits {
  return { perMinute: env.AI_LIMIT_PER_MINUTE, perDay: env.AI_LIMIT_PER_DAY };
}

// Rate-limited attempts are written down too, but they never count toward a limit: otherwise
// pressing the button again while waiting would make the wait longer.
// Indexing runs in the background (feature 10), so it never counts as one of the person's AI actions:
// it has its own daily cap. A search query's embedding (`EMBED_QUERY`) does count.
// A recording is the same: its transcription (`TRANSCRIBE`) is background work, and the parse that follows
// it (`VOICE_PARSE`) is the one counted action (feature 13 §4).
const counted = and(
  ne(aiUsage.status, "RATE_LIMITED"),
  ne(aiUsage.feature, "EMBED"),
  ne(aiUsage.feature, "TRANSCRIBE"),
);

export async function countToday(userId: string, timezone: string, now = new Date()) {
  const { start } = localDay(timezone, now);
  const [row] = await db
    .select({ n: count() })
    .from(aiUsage)
    .where(and(eq(aiUsage.userId, userId), counted, gte(aiUsage.createdAt, start)));
  return row?.n ?? 0;
}

export type UsageRecord = {
  userId: string;
  feature: AIFeature;
  provider: string;
  model: string;
  status: "SUCCESS" | "PROVIDER_ERROR" | "VALIDATION_ERROR" | "RATE_LIMITED";
  promptVersion: string;
  latencyMs?: number;
  tokens?: TokenUsage;
};

/** The in-process numbers for one call (V3 feature 13 §3). Labels are the feature and how it ended, never a person. */
function countCall(record: UsageRecord): void {
  try {
    const m = webMetrics();
    m.aiCalls.inc({ feature: record.feature, status: record.status });
    if (record.latencyMs)
      m.aiDuration.observe({ feature: record.feature }, record.latencyMs / 1000);
    if (record.tokens?.inputTokens)
      m.aiTokens.inc({ feature: record.feature, direction: "input" }, record.tokens.inputTokens);
    if (record.tokens?.outputTokens)
      m.aiTokens.inc({ feature: record.feature, direction: "output" }, record.tokens.outputTokens);
    const cost = estimateCostUsd(
      record.model,
      record.tokens?.inputTokens,
      record.tokens?.outputTokens,
    );
    if (cost) m.aiCostUsd.inc({ feature: record.feature }, cost);
  } catch {
    // A metric must never cost anyone an AI answer.
  }
}

/** Never stores a prompt or an answer: only what ran and how it ended. */
export async function recordUsage(record: UsageRecord): Promise<void> {
  countCall(record);
  await db.insert(aiUsage).values({
    userId: record.userId,
    feature: record.feature,
    provider: record.provider,
    model: record.model,
    status: record.status,
    promptVersion: record.promptVersion,
    latencyMs: Math.max(0, Math.round(record.latencyMs ?? 0)),
    inputTokens: record.tokens?.inputTokens ?? null,
    outputTokens: record.tokens?.outputTokens ?? null,
  });
}

/**
 * Throws `RATE_LIMITED` (with `retryAfterSeconds`) when the person is over a limit, after
 * recording the blocked attempt. Called by the request pipeline before any provider work.
 */
export async function checkLimits(
  userId: string,
  timezone: string,
  info: { feature: AIFeature; provider: string; model: string; promptVersion: string },
  now: Date = new Date(),
): Promise<void> {
  const limits = getLimits();
  const { start, nextMidnight } = localDay(timezone, now);
  const windowStart = new Date(now.getTime() - 60_000);

  const [recent, day] = await Promise.all([
    db
      .select({ at: aiUsage.createdAt })
      .from(aiUsage)
      .where(and(eq(aiUsage.userId, userId), counted, gte(aiUsage.createdAt, windowStart))),
    db
      .select({ n: count() })
      .from(aiUsage)
      .where(and(eq(aiUsage.userId, userId), counted, gte(aiUsage.createdAt, start))),
  ]);

  await enforceMonthlyBudget(userId, info, now);

  const check = evaluateLimits({
    recentAttempts: recent.map((r) => r.at),
    dayCount: day[0]?.n ?? 0,
    now,
    nextMidnight,
    limits,
  });
  if (check.ok) return;

  await recordUsage({ userId, status: "RATE_LIMITED", ...info });
  throw new AppError("RATE_LIMITED", rateLimitMessage(check), {
    retryAfterSeconds: check.retryAfterSeconds,
  });
}

/** What this person's AI use has cost so far this month, estimated from the price table. */
export async function monthlySpendUsd(userId: string, now: Date = new Date()): Promise<number> {
  const rows = await db
    .select({
      model: aiUsage.model,
      input: sql<number>`coalesce(sum(${aiUsage.inputTokens}), 0)::float`,
      output: sql<number>`coalesce(sum(${aiUsage.outputTokens}), 0)::float`,
    })
    .from(aiUsage)
    .where(
      and(
        eq(aiUsage.userId, userId),
        ne(aiUsage.status, "RATE_LIMITED"),
        gte(aiUsage.createdAt, monthStart(now)),
      ),
    )
    .groupBy(aiUsage.model);
  return rows.reduce((sum, r) => sum + (estimateCostUsd(r.model, r.input, r.output) ?? 0), 0);
}

/** Pauses the heavy features once the optional monthly budget is used (V3 feature 13 §10). A no-op when no budget is set. */
async function enforceMonthlyBudget(
  userId: string,
  info: { feature: AIFeature; provider: string; model: string; promptVersion: string },
  now: Date,
): Promise<void> {
  const budgetUsd = env.AI_MONTHLY_BUDGET_PER_USER;
  if (budgetUsd === undefined || !isHeavyFeature(info.feature)) return;
  const verdict = evaluateBudget({
    feature: info.feature,
    spentUsd: await monthlySpendUsd(userId, now),
    budgetUsd,
    now,
  });
  if (verdict.ok) return;
  await recordUsage({ userId, status: "RATE_LIMITED", ...info });
  throw new AppError("AI_DISABLED", verdict.message);
}
