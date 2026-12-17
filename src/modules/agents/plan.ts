import "server-only";
import { and, eq } from "drizzle-orm";
import type { Executor } from "@/db/executor";
import { agentPlans, approvalRequests } from "@/db/schema";
import { uuidv7 } from "@/lib/ids";
import {
  countByTool,
  hashPlan,
  makeOperation,
  MAX_PLAN_OPERATIONS,
  planRisk,
  summaryOf,
  type OperationTool,
  type StagedOperation,
} from "./operations";

// A plan and its approval (V3 feature 09 §3.4). The plan is the list of operations a run staged; the approval is one row in the
// shared `approval_requests` table, bound to the hash of that exact list. Creating a plan changes nothing in the workspace.

export type NewPlan = {
  planId: string;
  approvalId: string;
  risk: "LOCAL_REVERSIBLE" | "LOCAL_DESTRUCTIVE";
  operations: StagedOperation[];
  summary: string;
  autoApproved: boolean;
};

export function buildOperations(raw: { tool: string; input: unknown }[]): StagedOperation[] {
  const seen = new Set<string>();
  const out: StagedOperation[] = [];
  for (const [n, r] of raw.entries()) {
    const op = makeOperation(`o${n + 1}`, r.tool as OperationTool, r.input);
    // The same request twice (a model repeating itself) is one operation.
    if (seen.has(op.hash)) continue;
    seen.add(op.hash);
    out.push(op);
    if (out.length >= MAX_PLAN_OPERATIONS) break;
  }
  return out.map((op, n) => ({ ...op, id: `o${n + 1}` }));
}

/** The labels an approval row carries: kinds, no titles. */
export function approvalItems(operations: StagedOperation[]) {
  return Object.entries(countByTool(operations)).map(([tool, n]) => ({
    type: "operation",
    label: `${tool} × ${n}`,
  }));
}

/**
 * Stores the plan and asks for approval. With `autoApprove` the approval is recorded as approved at once; the caller decides
 * that from the person's setting and the bulk rule, never from anything the model said.
 */
export async function createPlan(
  executor: Executor,
  input: {
    userId: string;
    runId: string;
    operations: StagedOperation[];
    autoApprove: boolean;
  },
): Promise<NewPlan> {
  const { userId, runId, operations } = input;
  if (operations.length === 0) throw new Error("A plan needs at least one operation.");
  const risk = planRisk(operations.length);
  // A destructive plan is never approved on its own.
  const autoApproved = input.autoApprove && risk === "LOCAL_REVERSIBLE";
  const planId = uuidv7();
  const summary = summaryOf(operations);
  const [approval] = await executor
    .insert(approvalRequests)
    .values({
      userId,
      requesterType: "AGENT",
      requesterId: runId,
      stepRef: planId,
      riskClass: risk,
      summary,
      items: approvalItems(operations),
      inputHash: hashPlan(operations),
      status: autoApproved ? "APPROVED" : "PENDING",
      decidedAt: autoApproved ? new Date() : null,
    })
    .returning({ id: approvalRequests.id });
  await executor.insert(agentPlans).values({
    id: planId,
    runId,
    userId,
    operations,
    approvalId: approval!.id,
    autoApproved,
  });
  return { planId, approvalId: approval!.id, risk, operations, summary, autoApproved };
}

/**
 * Changes a plan the person is reviewing: some rows ticked off, a title or date edited. A new hash is computed and the pending
 * approval is moved to it, so an approval can only ever cover what is on the screen. Only while the approval is still pending.
 * Returns the new plan state, or null when no operation is left (the caller then rejects it).
 */
export async function rewritePlan(
  executor: Executor,
  input: { userId: string; planId: string; operations: StagedOperation[] },
): Promise<{ summary: string; risk: "LOCAL_REVERSIBLE" | "LOCAL_DESTRUCTIVE" } | null> {
  const { userId, planId, operations } = input;
  if (operations.length === 0) return null;
  const [plan] = await executor
    .select({ approvalId: agentPlans.approvalId })
    .from(agentPlans)
    .where(
      and(
        eq(agentPlans.id, planId),
        eq(agentPlans.userId, userId),
        eq(agentPlans.status, "PENDING"),
      ),
    )
    .limit(1);
  if (!plan?.approvalId) return null;
  const risk = planRisk(operations.length);
  const summary = summaryOf(operations);
  const moved = await executor
    .update(approvalRequests)
    .set({
      inputHash: hashPlan(operations),
      summary,
      riskClass: risk,
      items: approvalItems(operations),
    })
    .where(
      and(
        eq(approvalRequests.id, plan.approvalId),
        eq(approvalRequests.userId, userId),
        eq(approvalRequests.status, "PENDING"),
      ),
    )
    .returning({ id: approvalRequests.id });
  if (moved.length === 0) return null;
  await executor.update(agentPlans).set({ operations }).where(eq(agentPlans.id, planId));
  return { summary, risk };
}
