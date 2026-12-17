import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db/client";
import {
  approvalRequests,
  automationRunSteps,
  automationRuns,
  automations,
  type Automation,
  type AutomationDefinition,
} from "@/db/schema";
import { AppError } from "@/lib/errors";
import { getUserToday } from "@/lib/dates/today";
import { enqueue } from "@/lib/jobs/enqueue";
import { uuidv7 } from "@/lib/ids";
import { getDayPrefs } from "@/lib/preferences";
import { firstUnmet } from "./conditions";
import { onAgentDecision } from "@/modules/agents/approvals";
import { planAction } from "./actions";
import { assertReferencesOwned, loadLabels, loadSubject } from "./data";
import {
  ACTIONS,
  MAX_LIVE_AUTOMATIONS,
  TRIGGERS,
  describeAction,
  describeAutomation,
  describeCondition,
  normalizeDefinition,
  scheduleConfig,
  type ConditionType,
  type StoredDefinition,
} from "./definitions";
import { disableAutomation } from "./limits";
import { RUN_MAX_ATTEMPTS } from "./match";
import { StepError, errorMessage } from "./messages";
import { nextWindow } from "./schedule";

// Changing automations and their runs (V3 feature 08 §6). Every function takes the owner's id (from `requireUser`) and touches
// only that person's rows; a project, tag or template an automation names is re-checked here and again when a run uses it.

const definitionOf = (
  a: Pick<Automation, "trigger" | "conditions" | "actions">,
): AutomationDefinition => ({
  trigger: a.trigger,
  conditions: a.conditions,
  actions: a.actions,
});

function check(input: unknown): StoredDefinition {
  const result = normalizeDefinition(input);
  if (!result.ok) {
    throw new AppError("VALIDATION_ERROR", "Check the highlighted parts of this automation.", {
      fieldErrors: result.issues,
    });
  }
  return result.value;
}

async function owned(userId: string, id: string): Promise<Automation> {
  const [row] = await db
    .select()
    .from(automations)
    .where(
      and(eq(automations.id, id), eq(automations.userId, userId), isNull(automations.deletedAt)),
    )
    .limit(1);
  if (!row) throw new AppError("NOT_FOUND");
  return row;
}

async function assertRoom(userId: string) {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(automations)
    .where(and(eq(automations.userId, userId), isNull(automations.deletedAt)));
  if ((row?.n ?? 0) >= MAX_LIVE_AUTOMATIONS) {
    throw new AppError(
      "VALIDATION_ERROR",
      `You can have up to ${MAX_LIVE_AUTOMATIONS} automations. Delete one first.`,
    );
  }
}

export async function createAutomation(
  userId: string,
  input: { name: string; definition: unknown },
): Promise<{ id: string }> {
  const def = check(input.definition);
  await assertReferencesOwned(userId, def);
  await assertRoom(userId);
  const [row] = await db
    .insert(automations)
    .values({
      userId,
      name: input.name,
      trigger: def.trigger,
      conditions: def.conditions,
      actions: def.actions,
    })
    .returning({ id: automations.id });
  if (!row) throw new AppError("INTERNAL_ERROR");
  return row;
}

/** Changing what it does turns it off until its new version has been previewed. A new name alone changes nothing else. */
export async function updateAutomation(
  userId: string,
  input: { id: string; name?: string; definition?: unknown },
): Promise<{ version: number; enabled: boolean }> {
  const current = await owned(userId, input.id);
  const patch: Partial<typeof automations.$inferInsert> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.definition !== undefined) {
    const def = check(input.definition);
    await assertReferencesOwned(userId, def);
    if (JSON.stringify(def) !== JSON.stringify(definitionOf(current))) {
      Object.assign(patch, {
        trigger: def.trigger,
        conditions: def.conditions,
        actions: def.actions,
        version: current.version + 1,
        enabled: false,
        nextRunAt: null,
        disabledReason: current.enabled ? "USER" : current.disabledReason,
        consecutiveFailures: 0,
      });
    }
  }
  if (Object.keys(patch).length === 0)
    return { version: current.version, enabled: current.enabled };
  const [row] = await db
    .update(automations)
    .set(patch)
    .where(and(eq(automations.id, current.id), eq(automations.userId, userId)))
    .returning({ version: automations.version, enabled: automations.enabled });
  if (!row) throw new AppError("NOT_FOUND");
  return row;
}

export async function duplicateAutomation(userId: string, id: string): Promise<{ id: string }> {
  const source = await owned(userId, id);
  await assertRoom(userId);
  const [row] = await db
    .insert(automations)
    .values({
      userId,
      name: `${source.name} (copy)`.slice(0, 120),
      trigger: source.trigger,
      conditions: source.conditions,
      actions: source.actions,
    })
    .returning({ id: automations.id });
  if (!row) throw new AppError("INTERNAL_ERROR");
  return row;
}

export async function deleteAutomation(userId: string, id: string): Promise<void> {
  const current = await owned(userId, id);
  await db
    .update(automations)
    .set({ deletedAt: new Date(), enabled: false, nextRunAt: null })
    .where(eq(automations.id, current.id));
  // Waiting runs end now; queued ones end when they are picked up (the runner sees it is gone).
  await db
    .update(automationRuns)
    .set({ status: "CANCELLED", skipReason: "AUTOMATION_OFF", endedAt: new Date() })
    .where(and(eq(automationRuns.automationId, id), eq(automationRuns.status, "WAITING_APPROVAL")));
  await db
    .update(approvalRequests)
    .set({ status: "REJECTED", decidedAt: new Date() })
    .where(
      and(
        eq(approvalRequests.userId, userId),
        eq(approvalRequests.status, "PENDING"),
        inArray(
          approvalRequests.requesterId,
          db
            .select({ id: automationRuns.id })
            .from(automationRuns)
            .where(eq(automationRuns.automationId, id)),
        ),
      ),
    );
}

export async function restoreAutomation(userId: string, id: string): Promise<void> {
  const [row] = await db
    .select({ id: automations.id })
    .from(automations)
    .where(
      and(
        eq(automations.id, id),
        eq(automations.userId, userId),
        sql`${automations.deletedAt} is not null`,
      ),
    )
    .limit(1);
  if (!row) throw new AppError("NOT_FOUND");
  await assertRoom(userId);
  // Back as it was, but off.
  await db
    .update(automations)
    .set({ deletedAt: null, enabled: false })
    .where(eq(automations.id, id));
}

/** The preview sentence. For a saved automation, seeing it is what lets the person turn it on. */
export async function previewAutomation(
  userId: string,
  input: { id?: string; draft?: unknown },
): Promise<{ sentence: string; version: number | null; issues: Record<string, string> }> {
  let source: unknown;
  let version: number | null = null;
  let current: Automation | null = null;
  if (input.id) {
    current = await owned(userId, input.id);
    source = definitionOf(current);
    version = current.version;
  } else {
    source = input.draft;
  }
  const result = normalizeDefinition(source);
  if (!result.ok) return { sentence: "", version, issues: result.issues };
  const labels = await loadLabels(userId, result.value);
  const sentence = describeAutomation(result.value, labels);
  if (current) {
    await db
      .update(automations)
      .set({ previewedVersion: current.version })
      .where(eq(automations.id, current.id));
  }
  return { sentence, version, issues: {} };
}

export type TestReport = {
  /** False when the conditions do not hold for the item chosen. */
  wouldRun: boolean;
  needsSubject: boolean;
  conditions: { text: string; met: boolean | null }[];
  actions: { text: string; ok: boolean; message: string; requireApproval: boolean }[];
};

/** The dry run: evaluates the conditions on a chosen item and says what each action would do. Writes nothing. */
export async function testAutomation(
  userId: string,
  input: { id?: string; draft?: unknown; subject?: { type: "task" | "note"; id: string } },
): Promise<TestReport> {
  const source = input.id ? definitionOf(await owned(userId, input.id)) : input.draft;
  const def = check(source);
  const labels = await loadLabels(userId, def);
  const prefs = await getDayPrefs(userId);
  const now = new Date();
  const today = getUserToday(prefs, now);
  const spec = TRIGGERS[def.trigger.type];
  const needsSubject =
    def.conditions.length > 0 ||
    def.actions.some((a) => ACTIONS[a.type].needsSubject) ||
    spec.subject !== null;

  let subject = null;
  if (input.subject) {
    subject = await loadSubject(userId, input.subject.type, input.subject.id);
    if (!subject) throw new AppError("NOT_FOUND");
    if (spec.subject && subject.type !== spec.subject) {
      throw new AppError(
        "VALIDATION_ERROR",
        `This automation acts on ${spec.subject === "task" ? "a task" : "a note"}.`,
      );
    }
  }

  const unmet = subject
    ? firstUnmet(def.conditions as { type: ConditionType; config: unknown }[], subject, today)
    : null;
  const conditions = def.conditions.map((c, i) => ({
    text: describeCondition(c.type, c.config, labels),
    met: subject ? unmet === null || i < unmet : null,
  }));

  const actions: TestReport["actions"] = [];
  for (const [i, a] of def.actions.entries()) {
    const label = describeAction(a.type, a.config, labels);
    try {
      const planned = await planAction(a.type, a.config, {
        userId,
        automationId: input.id ?? "00000000-0000-0000-0000-000000000000",
        runId: "00000000-0000-0000-0000-000000000000",
        stepIdx: i,
        subject,
        prefs,
        now,
        today,
      });
      actions.push({
        text: label,
        ok: true,
        message: planned.text,
        requireApproval: a.requireApproval,
      });
    } catch (error) {
      if (error instanceof StepError) {
        actions.push({
          text: label,
          ok: false,
          message:
            error.code === "SUBJECT_REQUIRED"
              ? "Choose an item to test this step."
              : errorMessage(error.code),
          requireApproval: a.requireApproval,
        });
      } else throw error;
    }
  }
  return { wouldRun: unmet === null, needsSubject, conditions, actions };
}

export async function setAutomationEnabled(
  userId: string,
  input: { id: string; enabled: boolean },
): Promise<void> {
  const current = await owned(userId, input.id);
  if (!input.enabled) {
    await disableAutomation(db, current, "USER");
    return;
  }
  if (current.previewedVersion !== current.version) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Read the preview of this automation before turning it on.",
    );
  }
  const def = check(definitionOf(current));
  await assertReferencesOwned(userId, def);
  let nextRunAt: Date | null = null;
  if (def.trigger.type === "schedule") {
    const { timezone } = await getDayPrefs(userId);
    nextRunAt = nextWindow(scheduleConfig.parse(def.trigger.config), timezone, new Date()).at;
  }
  await db
    .update(automations)
    .set({ enabled: true, disabledReason: null, consecutiveFailures: 0, nextRunAt })
    .where(eq(automations.id, current.id));
}

async function queueRun(
  userId: string,
  automation: Automation,
  subject: { type: "task" | "note"; id: string } | null,
  base: Partial<typeof automationRuns.$inferInsert> = {},
): Promise<string> {
  const correlationId = uuidv7();
  return db.transaction(async (tx) => {
    const [run] = await tx
      .insert(automationRuns)
      .values({
        automationId: automation.id,
        automationVersion: automation.version,
        userId,
        correlationId,
        depth: 0,
        subjectType: subject?.type ?? null,
        subjectId: subject?.id ?? null,
        definition: definitionOf(automation),
        status: "QUEUED",
        ...base,
      })
      .returning({ id: automationRuns.id });
    if (!run) throw new AppError("INTERNAL_ERROR");
    await enqueue(tx, {
      type: "automation.run",
      payload: { runId: run.id },
      userId,
      dedupeKey: `automation.run:${run.id}`,
      maxAttempts: RUN_MAX_ATTEMPTS,
      correlationId,
    });
    return run.id;
  });
}

/** "Run" on a manual automation. The item, if there is one, must be the person's own. */
export async function runAutomationNow(
  userId: string,
  input: { id: string; subject?: { type: "task" | "note"; id: string } },
): Promise<{ runId: string }> {
  const automation = await owned(userId, input.id);
  if (!automation.enabled) throw new AppError("VALIDATION_ERROR", "Turn the automation on first.");
  if (automation.trigger.type !== "manual") {
    throw new AppError(
      "VALIDATION_ERROR",
      "Only an automation that you run yourself can be run here. Use Test to try the others.",
    );
  }
  if (input.subject && !(await loadSubject(userId, input.subject.type, input.subject.id))) {
    throw new AppError("NOT_FOUND");
  }
  return { runId: await queueRun(userId, automation, input.subject ?? null) };
}

async function ownedRun(userId: string, runId: string) {
  const [run] = await db
    .select()
    .from(automationRuns)
    .where(and(eq(automationRuns.id, runId), eq(automationRuns.userId, userId)))
    .limit(1);
  if (!run) throw new AppError("NOT_FOUND");
  return run;
}

/**
 * Tries a failed run again from its first unfinished step. If the automation was edited since, the edited steps are used, but
 * only when the steps already done are unchanged (nothing done is ever redone or undone).
 */
export async function retryRun(userId: string, runId: string): Promise<void> {
  const run = await ownedRun(userId, runId);
  if (run.status !== "FAILED")
    throw new AppError("VALIDATION_ERROR", "Only a failed run can be tried again.");
  const automation = await owned(userId, run.automationId);
  if (!automation.enabled) throw new AppError("VALIDATION_ERROR", "Turn the automation on first.");

  const steps = await db
    .select()
    .from(automationRunSteps)
    .where(eq(automationRunSteps.runId, runId));
  const done = steps
    .filter((s) => s.kind === "ACTION" && s.status === "OK")
    .map((s) => s.idx - run.definition.conditions.length);
  let definition: AutomationDefinition = run.definition;
  let version = run.automationVersion;
  if (automation.version !== run.automationVersion) {
    const now = definitionOf(automation);
    const same =
      JSON.stringify(now.trigger) === JSON.stringify(run.definition.trigger) &&
      JSON.stringify(now.conditions) === JSON.stringify(run.definition.conditions) &&
      done.every(
        (i) => JSON.stringify(now.actions[i]) === JSON.stringify(run.definition.actions[i]),
      );
    if (!same) {
      throw new AppError(
        "VALIDATION_ERROR",
        "The automation changed after this run did part of its work. Run it again instead.",
      );
    }
    if (now.actions.length !== run.definition.actions.length) {
      // Step rows are numbered; only an edit that keeps the same number of steps is picked up.
      throw new AppError("VALIDATION_ERROR", "The number of steps changed. Run it again instead.");
    }
    definition = now;
    version = automation.version;
    await db
      .delete(automationRunSteps)
      .where(and(eq(automationRunSteps.runId, runId), sql`${automationRunSteps.status} <> 'OK'`));
  } else {
    await db
      .delete(automationRunSteps)
      .where(and(eq(automationRunSteps.runId, runId), sql`${automationRunSteps.status} <> 'OK'`));
  }
  await db.transaction(async (tx) => {
    await tx
      .update(automationRuns)
      .set({
        status: "QUEUED",
        errorCode: null,
        skipReason: null,
        endedAt: null,
        retryCount: 0,
        definition,
        automationVersion: version,
      })
      .where(and(eq(automationRuns.id, runId), eq(automationRuns.status, "FAILED")));
    await enqueue(tx, {
      type: "automation.run",
      payload: { runId },
      userId,
      dedupeKey: `automation.run:${runId}:retry:${uuidv7()}`,
      maxAttempts: RUN_MAX_ATTEMPTS,
      correlationId: run.correlationId,
    });
  });
}

export async function cancelRun(userId: string, runId: string): Promise<void> {
  const run = await ownedRun(userId, runId);
  if (!["QUEUED", "WAITING_APPROVAL"].includes(run.status)) {
    throw new AppError("VALIDATION_ERROR", "This run can't be cancelled any more.");
  }
  await db.transaction(async (tx) => {
    await tx
      .update(automationRuns)
      .set({ status: "CANCELLED", skipReason: "CANCELLED_BY_USER", endedAt: new Date() })
      .where(
        and(
          eq(automationRuns.id, runId),
          inArray(automationRuns.status, ["QUEUED", "WAITING_APPROVAL"]),
        ),
      );
    await tx
      .update(automationRunSteps)
      .set({ status: "SKIPPED", endedAt: new Date() })
      .where(
        and(
          eq(automationRunSteps.runId, runId),
          inArray(automationRunSteps.status, ["PENDING", "WAITING_APPROVAL"]),
        ),
      );
    await tx
      .update(approvalRequests)
      .set({ status: "REJECTED", decidedAt: new Date() })
      .where(
        and(
          eq(approvalRequests.requesterId, runId),
          eq(approvalRequests.userId, userId),
          eq(approvalRequests.status, "PENDING"),
        ),
      );
  });
}

/** The person's answer to an approval. Only the owner may answer, once, before it expires. */
export async function decideApproval(
  userId: string,
  input: { id: string; decision: "APPROVED" | "REJECTED" },
): Promise<void> {
  const now = new Date();
  await db.transaction(async (tx) => {
    const [approval] = await tx
      .select()
      .from(approvalRequests)
      .where(and(eq(approvalRequests.id, input.id), eq(approvalRequests.userId, userId)))
      .limit(1);
    if (!approval) throw new AppError("NOT_FOUND");
    if (approval.status !== "PENDING")
      throw new AppError("VALIDATION_ERROR", "This approval has already been answered.");
    if (approval.expiresAt.getTime() <= now.getTime()) {
      await tx
        .update(approvalRequests)
        .set({ status: "EXPIRED", decidedAt: now })
        .where(eq(approvalRequests.id, approval.id));
      await tx
        .update(automationRuns)
        .set({ status: "CANCELLED", skipReason: "APPROVAL_EXPIRED", endedAt: now })
        .where(
          and(
            eq(automationRuns.id, approval.requesterId),
            eq(automationRuns.status, "WAITING_APPROVAL"),
          ),
        );
      throw new AppError("VALIDATION_ERROR", "This approval expired.");
    }
    const [decided] = await tx
      .update(approvalRequests)
      .set({ status: input.decision, decidedAt: now })
      .where(and(eq(approvalRequests.id, approval.id), eq(approvalRequests.status, "PENDING")))
      .returning({ id: approvalRequests.id });
    if (!decided) return;
    if (approval.requesterType === "AGENT") {
      await onAgentDecision(tx, approval, input.decision);
      return;
    }
    if (approval.requesterType !== "AUTOMATION") return;

    const runId = approval.requesterId;
    if (input.decision === "REJECTED") {
      await tx
        .update(automationRuns)
        .set({ status: "CANCELLED", skipReason: "APPROVAL_REJECTED", endedAt: now })
        .where(and(eq(automationRuns.id, runId), eq(automationRuns.status, "WAITING_APPROVAL")));
      await tx
        .update(automationRunSteps)
        .set({ status: "SKIPPED", endedAt: now })
        .where(
          and(
            eq(automationRunSteps.runId, runId),
            inArray(automationRunSteps.status, ["PENDING", "WAITING_APPROVAL"]),
          ),
        );
      return;
    }
    const [resumed] = await tx
      .update(automationRuns)
      .set({ status: "QUEUED" })
      .where(and(eq(automationRuns.id, runId), eq(automationRuns.status, "WAITING_APPROVAL")))
      .returning({ correlationId: automationRuns.correlationId });
    if (!resumed) return;
    await tx
      .update(automationRunSteps)
      .set({ status: "PENDING" })
      .where(
        and(eq(automationRunSteps.runId, runId), eq(automationRunSteps.status, "WAITING_APPROVAL")),
      );
    await enqueue(tx, {
      type: "automation.run",
      payload: { runId },
      userId,
      dedupeKey: `automation.run:${runId}:approved:${approval.id}`,
      maxAttempts: RUN_MAX_ATTEMPTS,
      correlationId: resumed.correlationId,
    });
  });
}
