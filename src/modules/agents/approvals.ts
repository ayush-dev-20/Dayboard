import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import type { Tx } from "@/db/executor";
import { agentPlans, agentRuns, type ApprovalRequest } from "@/db/schema";
import { enqueue } from "@/lib/jobs/enqueue";

// What an answer to an agent's approval does (V3 feature 09 §3.5). `decideApproval` (feature 08) records the answer on
// `approval_requests`; this keeps the plan and the run in step with it, in the same transaction.

/** Approved: queue the apply job (the card also applies straight away; whichever runs second finds the work done). Rejected: stop. */
export async function onAgentDecision(
  tx: Tx,
  approval: Pick<ApprovalRequest, "id" | "userId" | "requesterId">,
  decision: "APPROVED" | "REJECTED",
): Promise<void> {
  const now = new Date();
  if (decision === "REJECTED") {
    await tx
      .update(agentPlans)
      .set({ status: "REJECTED" })
      .where(and(eq(agentPlans.approvalId, approval.id), eq(agentPlans.status, "PENDING")));
    await tx
      .update(agentRuns)
      .set({ status: "COMPLETED", endedAt: now })
      .where(and(eq(agentRuns.id, approval.requesterId), eq(agentRuns.status, "WAITING_APPROVAL")));
    return;
  }
  await enqueue(tx, {
    type: "agent.apply",
    payload: { approvalId: approval.id },
    userId: approval.userId,
    dedupeKey: `agent.apply:${approval.id}`,
    maxAttempts: 5,
  });
}

/** Approvals that ran out of time: the plan expires and the run ends. */
export async function expireAgentPlans(
  approvals: { id: string; requesterId: string }[],
): Promise<void> {
  if (approvals.length === 0) return;
  await db
    .update(agentPlans)
    .set({ status: "EXPIRED" })
    .where(
      and(
        inArray(
          agentPlans.approvalId,
          approvals.map((a) => a.id),
        ),
        eq(agentPlans.status, "PENDING"),
      ),
    );
  await db
    .update(agentRuns)
    .set({ status: "COMPLETED", endedAt: new Date() })
    .where(
      and(
        inArray(
          agentRuns.id,
          approvals.map((a) => a.requesterId),
        ),
        eq(agentRuns.status, "WAITING_APPROVAL"),
      ),
    );
}
