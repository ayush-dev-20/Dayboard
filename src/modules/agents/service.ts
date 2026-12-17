import "server-only";
import { and, count, eq, gte, inArray, lt } from "drizzle-orm";
import { db } from "@/db/client";
import { loadScope } from "@/db/queries/assistant";
import { agentPlans, agentRuns, approvalRequests } from "@/db/schema";
import { dedupeRefs } from "@/lib/ai/assistant/scope";
import { localDay } from "@/lib/dates/today";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { uuidv7 } from "@/lib/ids";
import { enqueue } from "@/lib/jobs/enqueue";
import { getPreferences } from "@/lib/preferences";
import type { EditPlanInput, StartRunInput } from "@/lib/validations/agents";
import { decideApproval } from "@/modules/automations/service";
import { makeOperation, type OperationTool } from "./operations";
import { rewritePlan } from "./plan";
import { RUN_MAX_ATTEMPTS } from "./runner";

// Starting, stopping and editing runs (V3 feature 09 §3 and §5). Every function takes the signed-in person's id and reaches only
// their runs: anyone else's id is the same NOT_FOUND as a missing one.

const CONCURRENT_RUNS = 3;
/** A run that has not moved for this long no longer counts as running when limiting how many are at once. */
const CONCURRENT_WINDOW_MS = 10 * 60_000;

/** Is the agent usable for this person right now? Throws `AI_DISABLED` when it is not. */
export async function requireAgentEnabled(userId: string) {
  const prefs = await getPreferences(userId);
  if (!env.aiAvailable || !env.agentEnabled || !prefs.aiEnabled || !prefs.agentEnabled) {
    throw new AppError("AI_DISABLED", "Agent runs are turned off.");
  }
  return prefs;
}

async function enforceLimits(userId: string, timezone: string, now = new Date()) {
  const { start, nextMidnight } = localDay(timezone, now);
  const [today] = await db
    .select({ n: count() })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.userId, userId),
        eq(agentRuns.origin, "APP"),
        gte(agentRuns.createdAt, start),
      ),
    );
  if ((today?.n ?? 0) >= env.AGENT_DAILY_LIMIT) {
    throw new AppError("RATE_LIMITED", "You’ve used today’s runs. They reset at midnight.", {
      retryAfterSeconds: Math.max(1, Math.ceil((nextMidnight.getTime() - now.getTime()) / 1000)),
    });
  }
  const [live] = await db
    .select({ n: count() })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.userId, userId),
        eq(agentRuns.origin, "APP"),
        inArray(agentRuns.status, ["PLANNING", "RUNNING"]),
        gte(agentRuns.createdAt, new Date(now.getTime() - CONCURRENT_WINDOW_MS)),
      ),
    );
  if ((live?.n ?? 0) >= CONCURRENT_RUNS) {
    throw new AppError("RATE_LIMITED", "Three runs are already going. Wait for one to finish.", {
      retryAfterSeconds: 30,
    });
  }
}

/** Creates the run and queues its job. The route then also starts it at once (ADR 0022). */
export async function startRun(userId: string, input: StartRunInput): Promise<{ id: string }> {
  const prefs = await requireAgentEnabled(userId);
  const refs = dedupeRefs(input.scope ?? [], 5);
  if (refs === null) throw new AppError("VALIDATION_ERROR", "Pick up to 5 items.");
  // A missing, trashed or someone else's item is the same NOT_FOUND, before any model work.
  if (refs.length > 0) await loadScope(userId, refs);
  await enforceLimits(userId, prefs.timezone);

  const id = uuidv7();
  await db.transaction(async (tx) => {
    await tx.insert(agentRuns).values({
      id,
      userId,
      goal: input.goal,
      status: "PLANNING",
      origin: "APP",
      correlationId: uuidv7(),
      scope: refs,
    });
    await enqueue(tx, {
      type: "agent.run",
      queue: "ai",
      payload: { runId: id },
      userId,
      dedupeKey: `agent.run:${id}`,
      maxAttempts: RUN_MAX_ATTEMPTS + 3,
    });
  });
  return { id };
}

/** Stop. A run being planned stops at its next step; one waiting for approval is rejected. Nothing it staged is applied. */
export async function cancelRun(userId: string, runId: string): Promise<void> {
  const now = new Date();
  await db.transaction(async (tx) => {
    const [run] = await tx
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.id, runId), eq(agentRuns.userId, userId)))
      .for("update")
      .limit(1);
    if (!run) throw new AppError("NOT_FOUND");
    if (run.status === "PLANNING") {
      await tx
        .update(agentRuns)
        .set({ status: "CANCELLED", cancelRequestedAt: now, endedAt: now })
        .where(eq(agentRuns.id, runId));
    } else if (run.status === "RUNNING") {
      await tx.update(agentRuns).set({ cancelRequestedAt: now }).where(eq(agentRuns.id, runId));
    } else if (run.status === "WAITING_APPROVAL") {
      const plans = await tx
        .select({ id: agentPlans.id, approvalId: agentPlans.approvalId })
        .from(agentPlans)
        .where(and(eq(agentPlans.runId, runId), eq(agentPlans.status, "PENDING")));
      const approvalIds = plans.flatMap((p) => (p.approvalId ? [p.approvalId] : []));
      if (approvalIds.length > 0) {
        await tx
          .update(approvalRequests)
          .set({ status: "REJECTED", decidedAt: now })
          .where(
            and(inArray(approvalRequests.id, approvalIds), eq(approvalRequests.status, "PENDING")),
          );
      }
      await tx
        .update(agentPlans)
        .set({ status: "CANCELLED" })
        .where(and(eq(agentPlans.runId, runId), eq(agentPlans.status, "PENDING")));
      await tx
        .update(agentRuns)
        .set({ status: "CANCELLED", cancelRequestedAt: now, endedAt: now })
        .where(eq(agentRuns.id, runId));
    }
  });
}

/**
 * The person's edits on the approval card: rows ticked off, a title or a date changed. The plan gets a new hash and the pending
 * approval moves to it, so an approval can only ever cover what was on the screen. With every row ticked off, the plan is rejected.
 */
export async function editPlan(
  userId: string,
  input: EditPlanInput,
): Promise<{ rejected: boolean }> {
  const [plan] = await db
    .select()
    .from(agentPlans)
    .where(and(eq(agentPlans.id, input.planId), eq(agentPlans.userId, userId)))
    .limit(1);
  if (!plan) throw new AppError("NOT_FOUND");
  if (plan.status !== "PENDING" || !plan.approvalId) {
    throw new AppError("VALIDATION_ERROR", "This can’t be changed any more.");
  }
  const rows = new Map(input.rows.map((r) => [r.id, r]));
  const next = [];
  for (const op of plan.operations) {
    const row = rows.get(op.id);
    if (row && !row.include) continue;
    const edited = { ...op.input } as Record<string, unknown>;
    if (row?.title !== undefined && (op.tool === "createNote" || op.tool === "createTask")) {
      edited.title = row.title;
    }
    if (row?.dueDate !== undefined) {
      if (op.tool === "createTask") edited.dueDate = row.dueDate;
      if (op.tool === "updateTask") {
        const set = { ...(edited.set as Record<string, unknown>), dueDate: row.dueDate };
        edited.set = set;
      }
    }
    try {
      next.push(makeOperation(op.id, op.tool as OperationTool, edited));
    } catch {
      throw new AppError("VALIDATION_ERROR", "One of those changes isn’t valid.");
    }
  }
  if (next.length === 0) {
    await decideApproval(userId, { id: plan.approvalId, decision: "REJECTED" });
    return { rejected: true };
  }
  const moved = await rewritePlan(db, { userId, planId: plan.id, operations: next });
  if (!moved) throw new AppError("VALIDATION_ERROR", "This can’t be changed any more.");
  return { rejected: false };
}

/** Deletes runs past their 90 days; their steps, plans and effects go with them. */
export async function pruneRuns(now = new Date(), days = 90): Promise<number> {
  const rows = await db
    .delete(agentRuns)
    .where(lt(agentRuns.createdAt, new Date(now.getTime() - days * 86_400_000)))
    .returning({ id: agentRuns.id });
  return rows.length;
}
