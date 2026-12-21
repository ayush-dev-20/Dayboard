import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db/client";
import { env } from "@/lib/env";
import { estimateCostUsd, PRICES_AS_OF } from "@/lib/ai/pricing";

// The numbers on the operator page and in the database-derived metrics (V3 feature 13 §3, §5). One snapshot, computed once
// and kept for 30 seconds, so a scrape and a page view never double the work.
//
// CONTENT-FREE BY CONSTRUCTION: every field is a count, a duration, a byte size, a status, or the name of a bounded kind (a
// queue, a job type, an AI feature, an agent tool). There is no free-text field in this type, and no person's name or
// email. The only per-account figure is an opaque short id with counts and money, for "who is using the most". A test walks
// a real snapshot and checks that no string in it came from a person's data.

export type OperatorStats = {
  generatedAt: string;
  build: { version: string; gitSha: string; migrationsApplied: number | null };
  database: { pingMs: number; poolMax: number };
  events: {
    byStatus: Record<string, number>;
    oldestPendingSeconds: number | null;
    retrying: number;
  };
  jobs: {
    byQueueStatus: { queue: string; status: string; count: number }[];
    oldestPendingSeconds: number | null;
    avgSecondsByType: { type: string; seconds: number; runs: number }[];
  };
  worker: { count: number; heartbeatAgeSeconds: number | null };
  automations: {
    runsLastDay: Record<string, number>;
    disabledByReason: Record<string, number>;
    approvalsPending: number;
    oldestApprovalPendingSeconds: number | null;
    avgApprovalWaitSeconds: number | null;
  };
  agents: {
    runsLastDay: Record<string, number>;
    toolCallsLastDay: { tool: string; status: string; count: number }[];
  };
  ai: {
    pricesAsOf: string;
    byFeatureLastDay: AiFeatureRow[];
    costTodayUsd: number;
    unpricedCallsLastDay: number;
    topAccountsLastDay: { ref: string; calls: number; costUsd: number }[];
  };
  storage: { usedBytes: number; limitBytes: number | null };
  accounts: { total: number; active7: number; active30: number; pendingDeletions: number };
};

export type AiFeatureRow = {
  feature: string;
  calls: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
};

async function rows<T>(query: SQL): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

const num = (value: unknown): number => Number(value ?? 0);
const orNull = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

export async function computeOperatorStats(now = new Date()): Promise<OperatorStats> {
  const pingStart = performance.now();
  await db.execute(sql`select 1`);
  const pingMs = performance.now() - pingStart;

  const [
    migrations,
    eventStatus,
    eventOldest,
    eventRetrying,
    jobStatus,
    jobOldest,
    jobDurations,
    heartbeat,
    runStatus,
    disabled,
    approvals,
    agentRuns,
    agentTools,
    aiRows,
    aiAccounts,
    storage,
    accounts,
    pendingDeletions,
  ] = await Promise.all([
    rows<{ n: number }>(sql`select count(*)::int as n from drizzle.__drizzle_migrations`).catch(
      () => [{ n: -1 }],
    ),
    rows<{ status: string; n: number }>(
      sql`select status, count(*)::int as n from event_deliveries group by status`,
    ),
    rows<{ age: number | null }>(
      sql`select extract(epoch from (now() - min(created_at)))::float as age
          from event_deliveries where status in ('PENDING', 'FAILED')`,
    ),
    rows<{ n: number }>(
      sql`select count(*)::int as n from event_deliveries
          where attempts > 1 and status in ('PENDING', 'FAILED', 'RUNNING')`,
    ),
    rows<{ queue: string; status: string; n: number }>(
      sql`select queue, status, count(*)::int as n from jobs group by queue, status`,
    ),
    rows<{ age: number | null }>(
      sql`select extract(epoch from (now() - min(run_at)))::float as age
          from jobs where status in ('QUEUED', 'FAILED') and run_at <= now()`,
    ),
    rows<{ type: string; seconds: number; n: number }>(
      sql`select type, avg(extract(epoch from (finished_at - started_at)))::float as seconds, count(*)::int as n
          from jobs
          where status = 'SUCCEEDED' and started_at is not null and finished_at is not null
            and finished_at > now() - interval '1 hour'
          group by type`,
    ),
    rows<{ n: number; age: number | null }>(
      sql`select count(*)::int as n, extract(epoch from (now() - max(last_seen_at)))::float as age
          from worker_heartbeats`,
    ),
    rows<{ status: string; n: number }>(
      sql`select status, count(*)::int as n from automation_runs
          where created_at > now() - interval '1 day' group by status`,
    ),
    rows<{ reason: string; n: number }>(
      sql`select disabled_reason as reason, count(*)::int as n from automations
          where disabled_reason is not null and deleted_at is null group by disabled_reason`,
    ),
    rows<{ n: number; oldest: number | null; avg_wait: number | null }>(
      sql`select
            (select count(*)::int from approval_requests where status = 'PENDING') as n,
            (select extract(epoch from (now() - min(created_at)))::float
               from approval_requests where status = 'PENDING') as oldest,
            (select avg(extract(epoch from (decided_at - created_at)))::float
               from approval_requests
               where decided_at is not null and decided_at > now() - interval '1 day') as avg_wait`,
    ),
    rows<{ status: string; n: number }>(
      sql`select status, count(*)::int as n from agent_runs
          where created_at > now() - interval '1 day' group by status`,
    ),
    rows<{ tool: string; status: string; n: number }>(
      sql`select tool_name as tool, status, count(*)::int as n from agent_steps
          where tool_name is not null and started_at > now() - interval '1 day'
          group by tool_name, status`,
    ),
    rows<{
      feature: string;
      model: string;
      status: string;
      calls: number;
      input: number;
      output: number;
    }>(
      sql`select feature::text as feature, model, status::text as status, count(*)::int as calls,
                 coalesce(sum(input_tokens), 0)::float as input, coalesce(sum(output_tokens), 0)::float as output
          from ai_usage
          where created_at > now() - interval '1 day' and status <> 'RATE_LIMITED'
          group by feature, model, status`,
    ),
    rows<{ ref: string; model: string; calls: number; input: number; output: number }>(
      sql`select left(user_id::text, 8) as ref, model, count(*)::int as calls,
                 coalesce(sum(input_tokens), 0)::float as input, coalesce(sum(output_tokens), 0)::float as output
          from ai_usage
          where created_at > now() - interval '1 day' and status <> 'RATE_LIMITED'
          group by user_id, model`,
    ),
    rows<{ used: number }>(
      sql`select coalesce(sum(size_bytes), 0)::float as used from attachments where status = 'READY'`,
    ),
    rows<{ total: number; a7: number; a30: number }>(
      sql`select
            (select count(*)::int from "user") as total,
            (select count(distinct user_id)::int from session where updated_at > now() - interval '7 days') as a7,
            (select count(distinct user_id)::int from session where updated_at > now() - interval '30 days') as a30`,
    ),
    rows<{ n: number }>(
      sql`select count(*)::int as n from pending_deletions where cancelled_at is null`,
    ),
  ]);

  // Cost by feature and by account, from the dated price table. A model that is not priced adds calls but no dollars.
  const features = new Map<string, AiFeatureRow>();
  let costToday = 0;
  let unpriced = 0;
  for (const r of aiRows) {
    const row = features.get(r.feature) ?? {
      feature: r.feature,
      calls: 0,
      errors: 0,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    };
    row.calls += num(r.calls);
    if (r.status !== "SUCCESS") row.errors += num(r.calls);
    row.inputTokens += num(r.input);
    row.outputTokens += num(r.output);
    const cost = estimateCostUsd(r.model, num(r.input), num(r.output));
    if (cost === null) unpriced += num(r.calls);
    else {
      row.costUsd += cost;
      costToday += cost;
    }
    features.set(r.feature, row);
  }
  const perAccount = new Map<string, { calls: number; costUsd: number }>();
  for (const r of aiAccounts) {
    const row = perAccount.get(r.ref) ?? { calls: 0, costUsd: 0 };
    row.calls += num(r.calls);
    row.costUsd += estimateCostUsd(r.model, num(r.input), num(r.output)) ?? 0;
    perAccount.set(r.ref, row);
  }

  const toRecord = (list: { status: string; n: number }[]) =>
    Object.fromEntries(list.map((r) => [r.status, num(r.n)]));

  const applied = num(migrations[0]?.n);
  return {
    generatedAt: now.toISOString(),
    build: {
      version: process.env.APP_VERSION ?? "dev",
      gitSha: env.GIT_SHA ?? "unknown",
      migrationsApplied: applied >= 0 ? applied : null,
    },
    database: { pingMs: Math.round(pingMs * 10) / 10, poolMax: 3 },
    events: {
      byStatus: toRecord(eventStatus),
      oldestPendingSeconds: orNull(eventOldest[0]?.age),
      retrying: num(eventRetrying[0]?.n),
    },
    jobs: {
      byQueueStatus: jobStatus.map((r) => ({ queue: r.queue, status: r.status, count: num(r.n) })),
      oldestPendingSeconds: orNull(jobOldest[0]?.age),
      avgSecondsByType: jobDurations.map((r) => ({
        type: r.type,
        seconds: num(r.seconds),
        runs: num(r.n),
      })),
    },
    worker: { count: num(heartbeat[0]?.n), heartbeatAgeSeconds: orNull(heartbeat[0]?.age) },
    automations: {
      runsLastDay: toRecord(runStatus),
      disabledByReason: Object.fromEntries(disabled.map((r) => [r.reason, num(r.n)])),
      approvalsPending: num(approvals[0]?.n),
      oldestApprovalPendingSeconds: orNull(approvals[0]?.oldest),
      avgApprovalWaitSeconds: orNull(approvals[0]?.avg_wait),
    },
    agents: {
      runsLastDay: toRecord(agentRuns),
      toolCallsLastDay: agentTools.map((r) => ({
        tool: r.tool,
        status: r.status,
        count: num(r.n),
      })),
    },
    ai: {
      pricesAsOf: PRICES_AS_OF,
      byFeatureLastDay: [...features.values()].sort((a, b) => b.costUsd - a.costUsd),
      costTodayUsd: costToday,
      unpricedCallsLastDay: unpriced,
      topAccountsLastDay: [...perAccount.entries()]
        .map(([ref, v]) => ({ ref, calls: v.calls, costUsd: v.costUsd }))
        .sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls)
        .slice(0, 5),
    },
    storage: {
      usedBytes: num(storage[0]?.used),
      limitBytes: env.storageAvailable ? env.storageTotalLimitBytes : null,
    },
    accounts: {
      total: num(accounts[0]?.total),
      active7: num(accounts[0]?.a7),
      active30: num(accounts[0]?.a30),
      pendingDeletions: num(pendingDeletions[0]?.n),
    },
  };
}

const TTL_MS = 30_000;
type Cache = { at: number; value: OperatorStats; pending?: Promise<OperatorStats> };
const holder = globalThis as { __dayboardOperatorStats?: Cache };

/** The snapshot, at most 30 seconds old. Concurrent callers share one computation. */
export async function getOperatorStats(now = Date.now()): Promise<OperatorStats> {
  const cache = holder.__dayboardOperatorStats;
  if (cache && now - cache.at < TTL_MS) return cache.value;
  if (cache?.pending) return cache.pending;
  const pending = computeOperatorStats(new Date(now)).then((value) => {
    holder.__dayboardOperatorStats = { at: now, value };
    return value;
  });
  holder.__dayboardOperatorStats = {
    at: cache?.at ?? 0,
    value: cache?.value as OperatorStats,
    pending,
  };
  try {
    return await pending;
  } catch (error) {
    holder.__dayboardOperatorStats = cache;
    throw error;
  }
}

export function clearOperatorStatsCache(): void {
  holder.__dayboardOperatorStats = undefined;
}
