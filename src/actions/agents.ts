"use server";

import { revalidatePath } from "next/cache";
import { runAction, type ActionResult } from "@/lib/actions";
import { requireUser } from "@/lib/session";
import { applyPlanSchema, editPlanSchema } from "@/lib/validations/agents";
import { applyApprovedPlan, type ApplyOutcome } from "@/modules/agents/apply";
import { editPlan } from "@/modules/agents/service";

// Server Actions of the agent runtime (V3 feature 09 §7). Approving is not here: the person decides with `decideApproval`
// (feature 08). These two edit a plan before the decision and apply it after.

function refresh() {
  revalidatePath("/tasks", "layout");
  revalidatePath("/today");
  revalidatePath("/notes", "layout");
  revalidatePath("/assistant");
  revalidatePath("/automations", "layout");
}

/** The person ticked rows off or edited a title or date: the plan gets a new hash and the approval moves to it. */
export async function editAgentPlan(input: unknown): Promise<ActionResult<{ rejected: boolean }>> {
  return runAction("agents.editPlan", async () => {
    const user = await requireUser();
    const out = await editPlan(user.id, editPlanSchema.parse(input));
    refresh();
    return out;
  });
}

/**
 * Applies the plan behind an approval the person gave. Refused unless the approval is APPROVED, unexpired, theirs and matches
 * the plan's hash; a second call does nothing.
 */
export async function applyAgentPlan(input: unknown): Promise<ActionResult<ApplyOutcome>> {
  return runAction("agents.apply", async () => {
    const user = await requireUser();
    const { approvalId } = applyPlanSchema.parse(input);
    const out = await applyApprovedPlan(user.id, approvalId);
    refresh();
    return out;
  });
}
