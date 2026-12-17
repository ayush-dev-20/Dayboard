import "server-only";
import { and, eq, inArray, lt, or, sql } from "drizzle-orm";
import { db } from "@/db/client";
import type { Tx } from "@/db/executor";
import { assertOwnedNote } from "@/db/mutations/guards";
import { createNote, linkTaskNote } from "@/db/mutations/notes";
import { archiveNote } from "@/db/mutations/note-tree";
import { assignToProject } from "@/db/mutations/projects";
import { archiveTask, createTask, setTaskStatus, updateTask } from "@/db/mutations/tasks";
import {
  agentEffects,
  agentPlans,
  agentRuns,
  approvalRequests,
  auditLog,
  taskNotes,
} from "@/db/schema";
import { AppError } from "@/lib/errors";
import { textToDoc } from "@/lib/inbox/convert";
import { logger } from "@/lib/logger";
import { getPreferences } from "@/lib/preferences";
import { createThread } from "@/modules/comments/service";
import { withEventContext } from "@/modules/events/context";
import {
  hashPlan,
  isOperationTool,
  operationsIntact,
  summaryOf,
  type OperationInput,
  type StagedOperation,
} from "./operations";
import { countByTool } from "./operations";
import { recordStep } from "./steps";

// Applying an approved plan (V3 feature 09 §3.6). This is the only code that writes on an agent's behalf. It refuses unless an
// APPROVED, unexpired request of the same person matches the plan's hash; it runs each operation through the same mutation
// functions the screens use; it records each created thing under an effects key in the same transaction as the thing, so a
// crash and a retry cannot make a second one; and it writes one audit row per approval, with counts only.

const LEASE_SECONDS = 120;

export type ApplyOutcome = {
  planId: string;
  status: "APPLIED" | "FAILED";
  applied: number;
  failed: number;
  /** True when this call found the plan already applied and did nothing. */
  already: boolean;
};

/** The one thing an apply function needs to prove: that a verified approval exists. Only `applyApprovedPlan` makes one. */
type Proof = { readonly userId: string; readonly runId: string; readonly approvalId: string };

async function claimEffect(
  tx: Tx,
  proof: Proof,
  op: StagedOperation,
  entityType: string,
  entityId: string,
): Promise<boolean> {
  const [row] = await tx
    .insert(agentEffects)
    .values({
      key: `${proof.approvalId}:${op.id}`,
      runId: proof.runId,
      entityType,
      entityId,
    })
    .onConflictDoNothing()
    .returning({ key: agentEffects.key });
  return Boolean(row);
}

async function effectExists(proof: Proof, op: StagedOperation): Promise<boolean> {
  const [row] = await db
    .select({ key: agentEffects.key })
    .from(agentEffects)
    .where(eq(agentEffects.key, `${proof.approvalId}:${op.id}`))
    .limit(1);
  return Boolean(row);
}

type Done = { refs: { type: string; id: string }[]; skipped?: boolean };

async function applyOne(proof: Proof, op: StagedOperation): Promise<Done> {
  const { userId } = proof;
  if (!isOperationTool(op.tool)) throw new AppError("VALIDATION_ERROR");
  switch (op.tool) {
    case "createNote": {
      const input = op.input as OperationInput["createNote"];
      if (await effectExists(proof, op)) return { refs: [], skipped: true };
      return db.transaction(async (tx) => {
        const created = await createNote(
          userId,
          {
            title: input.title,
            projectId: input.projectId ?? null,
            linkTaskId: input.linkTaskId ?? null,
            ...(input.text?.trim() ? { contentJson: textToDoc(input.text) } : {}),
          },
          tx,
        );
        if (!(await claimEffect(tx, proof, op, "note", created.id))) {
          // Someone else applied it first: undo ours.
          throw new AppError("CONFLICT");
        }
        return { refs: [{ type: "note", id: created.id }] };
      });
    }
    case "createTask": {
      const input = op.input as OperationInput["createTask"];
      if (await effectExists(proof, op)) return { refs: [], skipped: true };
      const prefs = await getPreferences(userId);
      return db.transaction(async (tx) => {
        if (input.linkNoteId) await assertOwnedNote(tx, userId, input.linkNoteId);
        const task = await createTask(
          userId,
          {
            title: input.title,
            dueDate: input.dueDate ?? null,
            projectId: input.projectId ?? null,
            ...(input.priority ? { priority: input.priority } : {}),
          },
          { priority: prefs.defaultTaskPriority },
          tx,
        );
        if (!(await claimEffect(tx, proof, op, "task", task.id))) throw new AppError("CONFLICT");
        const refs = [{ type: "task", id: task.id }];
        if (input.linkNoteId) {
          await tx
            .insert(taskNotes)
            .values({ taskId: task.id, noteId: input.linkNoteId, userId })
            .onConflictDoNothing();
          refs.push({ type: "note", id: input.linkNoteId });
        }
        return { refs };
      });
    }
    case "updateTask": {
      const { taskId, set } = op.input as OperationInput["updateTask"];
      // Setting a value is the same the second time, so no effect row is needed.
      if (set.priority !== undefined || set.dueDate !== undefined) {
        await updateTask(userId, {
          id: taskId,
          ...(set.priority !== undefined ? { priority: set.priority } : {}),
          ...(set.dueDate !== undefined ? { dueDate: set.dueDate } : {}),
        });
      }
      if (set.projectId !== undefined) {
        await assignToProject(userId, {
          itemType: "task",
          itemId: taskId,
          projectId: set.projectId,
        });
      }
      if (set.status !== undefined) await setTaskStatus(userId, taskId, set.status);
      return { refs: [{ type: "task", id: taskId }] };
    }
    case "linkNoteToTask": {
      const { taskId, noteId } = op.input as OperationInput["linkNoteToTask"];
      await linkTaskNote(userId, taskId, noteId);
      return {
        refs: [
          { type: "task", id: taskId },
          { type: "note", id: noteId },
        ],
      };
    }
    case "archiveItem": {
      const { type, id } = op.input as OperationInput["archiveItem"];
      if (type === "task") await archiveTask(userId, id, true);
      else await archiveNote(userId, id, true);
      return { refs: [{ type, id }] };
    }
    case "createComment": {
      const input = op.input as OperationInput["createComment"];
      // A comment opens its own transaction, so the claim is taken first: a crash in between means "maybe posted", never twice.
      const claimed = await db.transaction((tx) =>
        claimEffect(tx, proof, op, "comment", proof.runId),
      );
      if (!claimed) return { refs: [], skipped: true };
      try {
        const thread = await createThread(userId, input);
        await db
          .update(agentEffects)
          .set({ entityId: thread.id })
          .where(eq(agentEffects.key, `${proof.approvalId}:${op.id}`));
        return { refs: [{ type: input.targetType.toLowerCase(), id: input.targetId }] };
      } catch (error) {
        await db.delete(agentEffects).where(eq(agentEffects.key, `${proof.approvalId}:${op.id}`));
        throw error;
      }
    }
  }
}

/**
 * Applies the plan behind an approval. Safe to call twice and from two places (the card and the job): the second finds the
 * work done. Throws `NOT_FOUND` for anything that is not the person's, and `VALIDATION_ERROR` unless the approval is APPROVED,
 * unexpired and still matches the plan.
 */
export async function applyApprovedPlan(userId: string, approvalId: string): Promise<ApplyOutcome> {
  const now = new Date();
  const [approval] = await db
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.id, approvalId),
        eq(approvalRequests.userId, userId),
        eq(approvalRequests.requesterType, "AGENT"),
      ),
    )
    .limit(1);
  if (!approval) throw new AppError("NOT_FOUND");
  const [plan] = await db
    .select()
    .from(agentPlans)
    .where(and(eq(agentPlans.approvalId, approvalId), eq(agentPlans.userId, userId)))
    .limit(1);
  if (!plan) throw new AppError("NOT_FOUND");

  if (plan.status === "APPLIED" || plan.status === "FAILED") {
    return {
      planId: plan.id,
      status: plan.status,
      applied: 0,
      failed: 0,
      already: true,
    };
  }
  if (approval.status !== "APPROVED") {
    throw new AppError("VALIDATION_ERROR", "This needs your approval first.");
  }
  if (approval.expiresAt.getTime() <= now.getTime()) {
    throw new AppError("VALIDATION_ERROR", "This approval expired. Ask again.");
  }
  // The approval covers exactly this list. Anything else (an edited row in the database, a stale copy) is refused.
  if (!operationsIntact(plan.operations) || hashPlan(plan.operations) !== approval.inputHash) {
    throw new AppError(
      "VALIDATION_ERROR",
      "This plan changed after it was approved. Review it again.",
    );
  }

  // One worker at a time. A crashed worker's lease runs out and the next one resumes (effects keys stop duplicates).
  const [leased] = await db
    .update(agentPlans)
    .set({ status: "APPLYING", applyLeaseAt: now })
    .where(
      and(
        eq(agentPlans.id, plan.id),
        or(
          eq(agentPlans.status, "PENDING"),
          and(
            eq(agentPlans.status, "APPLYING"),
            lt(agentPlans.applyLeaseAt, sql`now() - make_interval(secs => ${LEASE_SECONDS})`),
          ),
        ),
      ),
    )
    .returning({ id: agentPlans.id });
  if (!leased) throw new AppError("CONFLICT", "That plan is being applied.");

  const [run] = await db.select().from(agentRuns).where(eq(agentRuns.id, plan.runId)).limit(1);
  if (!run) throw new AppError("NOT_FOUND");

  // The audit row is claimed once per approval; a resumed apply finds it and continues.
  await db
    .insert(auditLog)
    .values({
      userId,
      source: run.origin === "MCP" ? "MCP" : "AGENT",
      action: "agent.apply",
      entityRefs: [],
      proposalId: approvalId,
      summary: "Applying a plan",
    })
    .onConflictDoNothing();

  const proof: Proof = { userId, runId: run.id, approvalId };
  const refs: { type: string; id: string }[] = [];
  let applied = 0;
  let failed = 0;
  const okTools: { tool: string }[] = [];
  await withEventContext(
    { source: `AGENT:${run.id}`, actorId: null, depth: 1, correlationId: run.correlationId },
    async () => {
      for (const op of plan.operations) {
        try {
          const done = await applyOne(proof, op);
          applied += 1;
          okTools.push({ tool: op.tool });
          refs.push(...done.refs);
        } catch (error) {
          failed += 1;
          if (!(error instanceof AppError)) logger.warn("an agent operation failed", { error });
        }
      }
    },
  );

  const status = applied > 0 ? "APPLIED" : "FAILED";
  const summary =
    applied > 0
      ? `${summaryOf(okTools, true)}${failed ? `, ${failed} failed` : ""}`.slice(0, 200)
      : "Nothing could be applied";
  await db
    .update(auditLog)
    .set({ entityRefs: refs.slice(0, 100), summary })
    .where(and(eq(auditLog.userId, userId), eq(auditLog.proposalId, approvalId)));
  await db
    .update(agentPlans)
    .set({ status, appliedAt: new Date(), applyLeaseAt: null })
    .where(eq(agentPlans.id, plan.id));
  await db
    .update(agentRuns)
    .set({ status: "COMPLETED", endedAt: new Date() })
    .where(
      and(eq(agentRuns.id, run.id), inArray(agentRuns.status, ["WAITING_APPROVAL", "RUNNING"])),
    );
  await recordStep(run.id, {
    kind: "APPLY",
    toolName: null,
    status: applied > 0 ? "OK" : "FAILED",
    summary: { applied, failed, tools: countByTool(okTools) },
    errorCode: applied > 0 ? undefined : "NOTHING_APPLIED",
  });
  return { planId: plan.id, status, applied, failed, already: false };
}
