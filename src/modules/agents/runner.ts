import { withSpan } from "@/lib/observability/trace";
import "server-only";
import { and, eq, lt, or } from "drizzle-orm";
import { db } from "@/db/client";
import { loadScope } from "@/db/queries/assistant";
import { agentRuns, agentSteps, notifications } from "@/db/schema";
import { runAssistantTurn } from "@/lib/ai";
import type { ContextRef } from "@/lib/ai/assistant-types";
import { blockFor } from "@/lib/ai/assistant/tools";
import { READ_CHARS, SourceRegistry } from "@/lib/ai/assistant/registry";
import { agentPrompt, agentSystem, PROMPT_VERSIONS } from "@/lib/ai/prompts";
import type { AssistantTool, AssistantTools, ToolResult } from "@/lib/ai/provider";
import { MAX_ITEMS } from "@/lib/ai/context";
import { getUserToday } from "@/lib/dates/today";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { getPreferences } from "@/lib/preferences";
import { RetryAfter } from "@/lib/jobs/types";
import { applyApprovedPlan } from "./apply";
import { buildOperations, createPlan } from "./plan";
import { MAX_PLAN_OPERATIONS } from "./operations";
import { finishStep, recordStep, startStep } from "./steps";
import { availableTools } from "./tools/registry";
import type { AgentTool, ToolContext } from "./tools/types";

// One run of the agent (V3 feature 09 §3, docs/decisions/0022). The loop is the V2 assistant's tool loop with the registry's
// tools. Read tools run; stage tools only record what the model asked for. Every step is written before the next one starts. The run
// ends in an answer, or in a plan waiting for the person's approval. A retry plans again from the goal: planning only reads and
// stages, so nothing is lost or doubled; applying (apply.ts) is the part that resumes.

export const RUN_MAX_ATTEMPTS = 3;
const MAX_ANSWER_CHARS = 4000;
const CANCEL_POLL_MS = 1500;
/** A run that has been RUNNING longer than its own time limit plus this is taken to have died. */
const STALE_GRACE_MS = 60_000;
const STEP_LIMIT_TEXT =
  "You have used the steps allowed for one run. Do not call more tools: finish with what you have.";
const CAP_TEXT = "That plan is full. Do not stage more; finish with what you have.";

class Cancelled extends Error {}

type RunEnd = { kind: "done" } | { kind: "retry" } | { kind: "gone" };

/** Called by the `agent.run` job and, straight after a run starts, by the route. Safe to call twice. */
export async function runAgentRun(
  runId: string,
  options: { attempt: number; maxAttempts: number; signal?: AbortSignal },
): Promise<RunEnd> {
  const timeoutMs = env.AGENT_RUN_TIMEOUT_SECONDS * 1000;
  const now = new Date();
  const staleBefore = new Date(now.getTime() - timeoutMs - STALE_GRACE_MS);
  const [run] = await db
    .update(agentRuns)
    .set({
      status: "RUNNING",
      startedAt: now,
      errorCode: null,
      promptVersion: PROMPT_VERSIONS.AGENT_RUN,
    })
    .where(
      and(
        eq(agentRuns.id, runId),
        eq(agentRuns.origin, "APP"),
        or(
          eq(agentRuns.status, "PLANNING"),
          and(eq(agentRuns.status, "RUNNING"), lt(agentRuns.startedAt, staleBefore)),
        ),
      ),
    )
    .returning();
  if (!run) {
    const [current] = await db
      .select({ status: agentRuns.status })
      .from(agentRuns)
      .where(eq(agentRuns.id, runId))
      .limit(1);
    if (!current) return { kind: "gone" };
    // Someone else is running it: come back later in case they die. Anything else is finished.
    if (current.status === "RUNNING")
      throw new RetryAfter(90_000, "Another worker is running this.");
    return { kind: "done" };
  }

  const userId = run.userId;
  const fail = async (code: string) => {
    await db
      .update(agentRuns)
      .set({ status: "FAILED", errorCode: code, endedAt: new Date() })
      .where(and(eq(agentRuns.id, runId), eq(agentRuns.status, "RUNNING")));
    await db
      .insert(notifications)
      .values({ userId, kind: "AGENT_FAILED", resourceType: "AGENT_RUN", resourceId: runId });
  };
  const cancelled = async () => {
    await db
      .update(agentRuns)
      .set({ status: "CANCELLED", endedAt: new Date() })
      .where(and(eq(agentRuns.id, runId), eq(agentRuns.status, "RUNNING")));
  };

  if (run.cancelRequestedAt) {
    await cancelled();
    return { kind: "done" };
  }

  // A retry plans again: forget the earlier attempt's steps.
  await db.delete(agentSteps).where(eq(agentSteps.runId, runId));
  await db.update(agentRuns).set({ stepCount: 0, answer: null }).where(eq(agentRuns.id, runId));

  const prefs = await getPreferences(userId);
  if (!env.aiAvailable || !prefs.aiEnabled || !prefs.agentEnabled || !env.agentEnabled) {
    await fail("AI_DISABLED");
    return { kind: "done" };
  }
  const dayPrefs = { timezone: prefs.timezone, startOfDay: prefs.startOfDay.slice(0, 5) };
  const today = getUserToday({ timezone: prefs.timezone, startOfDay: prefs.startOfDay });

  let scoped: Awaited<ReturnType<typeof loadScope>> | null = null;
  const refs = run.scope as ContextRef[];
  if (refs.length > 0) {
    try {
      scoped = await loadScope(userId, refs);
    } catch (error) {
      if (error instanceof AppError && error.code === "NOT_FOUND") {
        await fail("SCOPE_GONE");
        return { kind: "done" };
      }
      throw error;
    }
  }

  const registry = new SourceRegistry(MAX_ITEMS, 30_000);
  const share = Math.floor(30_000 / Math.max(scoped?.items.length ?? 1, 1));
  for (const item of scoped?.items ?? []) {
    registry.register(
      { ...item, reasons: { via: "opened", matchedTerms: [], passage: null } },
      Math.min(READ_CHARS, Math.max(1500, share - 200)),
    );
  }
  const contextBlocks = scoped?.items.length ? registry.all.map(blockFor).join("\n\n") : null;

  const ctx: ToolContext = {
    userId,
    origin: "APP",
    prefs: dayPrefs,
    today,
    scope: scoped?.scope ?? null,
    registry,
    scopes: null,
    seesEventTitles: prefs.planningSeesTitles,
  };
  const tools = await availableTools({ userId, scopes: null });

  const controller = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;
  let wasCancelled = false;
  let toolCalls = 0;
  let hitLimit = false;
  const staged: { tool: string; input: unknown }[] = [];

  const checkCancel = async () => {
    if (wasCancelled) return true;
    const [row] = await db
      .select({ at: agentRuns.cancelRequestedAt })
      .from(agentRuns)
      .where(eq(agentRuns.id, runId))
      .limit(1);
    if (row?.at) {
      wasCancelled = true;
      controller.abort();
    }
    return wasCancelled;
  };
  const poll = setInterval(() => void checkCancel().catch(() => undefined), CANCEL_POLL_MS);

  async function runTool(tool: AgentTool, raw: unknown): Promise<ToolResult> {
    if (await checkCancel()) throw new Cancelled();
    if (toolCalls >= env.AGENT_MAX_STEPS) {
      hitLimit = true;
      return { text: STEP_LIMIT_TEXT };
    }
    const parsed = tool.inputSchema.safeParse(raw);
    if (!parsed.success) {
      await recordStep(runId, {
        kind: tool.kind === "stage" ? "STAGE" : "TOOL",
        toolName: tool.name,
        status: "FAILED",
        errorCode: "VALIDATION_ERROR",
      });
      return { text: "That call was not valid. Check the fields and try again." };
    }
    toolCalls += 1;
    const step = await startStep(runId, tool.kind === "stage" ? "STAGE" : "TOOL", tool.name);
    try {
      const outcome = await withSpan("agent.tool", { tool: tool.name }, () =>
        tool.execute(ctx, parsed.data),
      );
      const operations = outcome.operations ?? [];
      if (operations.length > 0) {
        if (staged.length + operations.length > MAX_PLAN_OPERATIONS) {
          await finishStep(step, { status: "FAILED", errorCode: "PLAN_FULL" });
          return { text: CAP_TEXT };
        }
        staged.push(...operations);
      }
      // A refused stage (nothing staged) is a failed step, said in words.
      const refused = tool.kind === "stage" && operations.length === 0;
      await finishStep(step, {
        status: refused ? "FAILED" : "OK",
        summary: tool.summarize(parsed.data, outcome),
        errorCode: refused ? "NOT_STAGED" : undefined,
      });
      return { text: outcome.text, items: outcome.items };
    } catch (error) {
      await finishStep(step, {
        status: "FAILED",
        errorCode: error instanceof AppError ? error.code : "INTERNAL_ERROR",
      });
      if (!(error instanceof AppError))
        logger.warn("an agent tool failed", { tool: tool.name, error });
      return { text: "That tool didn’t work. Carry on without it." };
    }
  }

  const assistantTools: AssistantTools = {};
  for (const tool of tools) {
    const wrapped: AssistantTool = {
      description: tool.description,
      inputSchema: tool.inputSchema,
      execute: (raw) => runTool(tool, raw),
    };
    assistantTools[tool.name] = wrapped;
  }

  const session = runAssistantTurn({
    userId,
    feature: "AGENT_RUN",
    system: agentSystem({
      today,
      timezone: prefs.timezone,
      scoped: scoped !== null,
      maxSteps: env.AGENT_MAX_STEPS,
      memory: tools.some((t) => t.name === "getMemories"),
    }),
    messages: [{ role: "user", text: agentPrompt(run.goal, contextBlocks) }],
    tools: assistantTools,
    maxSteps: env.AGENT_MAX_STEPS + 1,
    maxOutputTokens: 1500,
    fixture: {
      goal: run.goal,
      today,
      tools: tools.map((t) => t.name),
      contexts: scoped?.items.map((i) => ({ type: i.type, id: i.id, title: i.title })) ?? [],
    },
    signal,
    timeoutMs,
  });

  let answer = "";
  let ok = false;
  let failure: unknown = null;
  try {
    for await (const event of session.events) {
      if (event.type === "text") answer += event.delta;
    }
    ok = true;
  } catch (error) {
    failure = error;
  } finally {
    clearInterval(poll);
    await session.finish(ok).catch(() => undefined);
  }

  if (wasCancelled || (await checkCancel())) {
    await cancelled();
    return { kind: "done" };
  }

  const timedOut = failure !== null && signal.aborted === false && isTimeout(failure);
  if (failure !== null && !timedOut) {
    if (options.attempt < options.maxAttempts) {
      // Hand the run back so the retry can claim it.
      await db
        .update(agentRuns)
        .set({ status: "PLANNING" })
        .where(and(eq(agentRuns.id, runId), eq(agentRuns.status, "RUNNING")));
      throw failure;
    }
    await fail(failure instanceof AppError ? failure.code : "AI_PROVIDER_ERROR");
    return { kind: "done" };
  }
  if (timedOut) hitLimit = true;

  // The closing note: where the answer came from (labels and ids, not text).
  await recordStep(runId, {
    kind: "NOTE",
    toolName: null,
    status: "OK",
    summary: {
      refs: registry.sources().map((s) => ({ type: s.type, id: s.id, label: s.label })),
      ...(hitLimit ? { note: "limit" } : {}),
    },
  });

  const finalAnswer = answer.trim().slice(0, MAX_ANSWER_CHARS) || null;
  const operations = buildOperations(staged);
  if (operations.length === 0) {
    await db
      .update(agentRuns)
      .set({
        status: timedOut ? "FAILED" : "COMPLETED",
        errorCode: timedOut ? "TIMEOUT" : null,
        answer: finalAnswer,
        endedAt: new Date(),
      })
      .where(and(eq(agentRuns.id, runId), eq(agentRuns.status, "RUNNING")));
    return { kind: "done" };
  }

  const plan = await db.transaction(async (tx) => {
    const created = await createPlan(tx, {
      userId,
      runId,
      operations,
      autoApprove: prefs.agentAutoReversible,
    });
    await tx
      .update(agentRuns)
      .set({
        status: created.autoApproved ? "RUNNING" : "WAITING_APPROVAL",
        answer: finalAnswer,
        ...(timedOut ? { errorCode: "TIMEOUT" } : {}),
      })
      .where(eq(agentRuns.id, runId));
    if (!created.autoApproved) {
      await tx.insert(notifications).values({
        userId,
        kind: "AGENT_APPROVAL",
        resourceType: "AGENT_RUN",
        resourceId: runId,
      });
    }
    return created;
  });
  if (plan.autoApproved) {
    // The person's own setting, and the plan is small and reversible: apply it now.
    await applyApprovedPlan(userId, plan.approvalId);
  }
  return { kind: "done" };
}

function isTimeout(error: unknown): boolean {
  const e = error as { name?: string; message?: string } | null;
  return Boolean(e && (e.name === "TimeoutError" || /abort|timed? ?out/i.test(e.message ?? "")));
}
