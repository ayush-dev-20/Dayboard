"use server";

import { revalidatePath } from "next/cache";
import { runAction, type ActionResult } from "@/lib/actions";
import { requireUser } from "@/lib/session";
import {
  automationIdSchema,
  automationPicksSchema,
  createAutomationSchema,
  decideApprovalSchema,
  listApprovalsSchema,
  listRunsSchema,
  previewSchema,
  runIdSchema,
  runNowSchema,
  setEnabledSchema,
  subjectSchema,
  testSchema,
  updateAutomationSchema,
} from "@/lib/validations/automations";
import * as queries from "@/modules/automations/queries";
import * as service from "@/modules/automations/service";
import { z } from "zod";

// Server Actions of the automation engine (V3 feature 08 §6). Each starts with who is asking, checks its input with Zod, and
// reaches only that person's automations. Every answer is a plain object; nothing is thrown at the browser.

const PATH = "/automations";
const refresh = () => revalidatePath(PATH, "layout");

export async function createAutomation(input: unknown): Promise<ActionResult<{ id: string }>> {
  return runAction("automations.create", async () => {
    const user = await requireUser();
    const created = await service.createAutomation(user.id, createAutomationSchema.parse(input));
    refresh();
    return created;
  });
}

export async function updateAutomation(
  input: unknown,
): Promise<ActionResult<{ version: number; enabled: boolean }>> {
  return runAction("automations.update", async () => {
    const user = await requireUser();
    const out = await service.updateAutomation(user.id, updateAutomationSchema.parse(input));
    refresh();
    return out;
  });
}

export async function duplicateAutomation(input: unknown): Promise<ActionResult<{ id: string }>> {
  return runAction("automations.duplicate", async () => {
    const user = await requireUser();
    const copy = await service.duplicateAutomation(user.id, automationIdSchema.parse(input).id);
    refresh();
    return copy;
  });
}

export async function deleteAutomation(input: unknown): Promise<ActionResult> {
  return runAction("automations.delete", async () => {
    const user = await requireUser();
    await service.deleteAutomation(user.id, automationIdSchema.parse(input).id);
    refresh();
  });
}

export async function restoreAutomation(input: unknown): Promise<ActionResult> {
  return runAction("automations.restore", async () => {
    const user = await requireUser();
    await service.restoreAutomation(user.id, automationIdSchema.parse(input).id);
    refresh();
  });
}

export async function previewAutomation(
  input: unknown,
): Promise<ActionResult<Awaited<ReturnType<typeof service.previewAutomation>>>> {
  return runAction("automations.preview", async () => {
    const user = await requireUser();
    return service.previewAutomation(user.id, previewSchema.parse(input));
  });
}

export async function testAutomation(
  input: unknown,
): Promise<ActionResult<Awaited<ReturnType<typeof service.testAutomation>>>> {
  return runAction("automations.test", async () => {
    const user = await requireUser();
    return service.testAutomation(user.id, testSchema.parse(input));
  });
}

export async function setAutomationEnabled(input: unknown): Promise<ActionResult> {
  return runAction("automations.setEnabled", async () => {
    const user = await requireUser();
    await service.setAutomationEnabled(user.id, setEnabledSchema.parse(input));
    refresh();
  });
}

export async function runAutomationNow(input: unknown): Promise<ActionResult<{ runId: string }>> {
  return runAction("automations.runNow", async () => {
    const user = await requireUser();
    const out = await service.runAutomationNow(user.id, runNowSchema.parse(input));
    refresh();
    return out;
  });
}

export async function retryRun(input: unknown): Promise<ActionResult> {
  return runAction("automations.retryRun", async () => {
    const user = await requireUser();
    await service.retryRun(user.id, runIdSchema.parse(input).runId);
    refresh();
  });
}

export async function cancelRun(input: unknown): Promise<ActionResult> {
  return runAction("automations.cancelRun", async () => {
    const user = await requireUser();
    await service.cancelRun(user.id, runIdSchema.parse(input).runId);
    refresh();
  });
}

export async function decideApproval(input: unknown): Promise<ActionResult> {
  return runAction("automations.decideApproval", async () => {
    const user = await requireUser();
    await service.decideApproval(user.id, decideApprovalSchema.parse(input));
    refresh();
  });
}

// ---- Reads the pages ask for after the first render --------------------------------------------------------------------

export async function listAutomationRuns(
  input: unknown,
): Promise<ActionResult<Awaited<ReturnType<typeof queries.listRuns>>>> {
  return runAction("automations.listRuns", async () => {
    const user = await requireUser();
    return queries.listRuns(user.id, listRunsSchema.parse(input ?? {}));
  });
}

export async function getAutomationRun(
  input: unknown,
): Promise<ActionResult<Awaited<ReturnType<typeof queries.getRun>>>> {
  return runAction("automations.getRun", async () => {
    const user = await requireUser();
    return queries.getRun(user.id, runIdSchema.parse(input).runId);
  });
}

export async function listAutomationApprovals(
  input: unknown,
): Promise<ActionResult<Awaited<ReturnType<typeof queries.listApprovals>>>> {
  return runAction("automations.listApprovals", async () => {
    const user = await requireUser();
    return queries.listApprovals(user.id, listApprovalsSchema.parse(input ?? {}).status);
  });
}

export async function listTestSubjects(
  input: unknown,
): Promise<ActionResult<{ id: string; title: string }[]>> {
  return runAction("automations.testSubjects", async () => {
    const user = await requireUser();
    const { type } = z.strictObject({ type: subjectSchema.shape.type }).parse(input);
    return queries.recentSubjects(user.id, type);
  });
}

/** The command menu's pickers: Run automation…, Turn automation on…, Turn automation off… (V3 feature 11 §3). */
export async function listAutomationPicks(
  input: unknown,
): Promise<ActionResult<queries.AutomationPick[]>> {
  return runAction("automations.picks", async () => {
    const user = await requireUser();
    return queries.listAutomationPicks(user.id, automationPicksSchema.parse(input).for);
  });
}
