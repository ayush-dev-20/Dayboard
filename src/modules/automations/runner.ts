import "server-only";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db/client";
import {
  approvalRequests,
  auditLog,
  automationEffects,
  automationRunSteps,
  automationRuns,
  automations,
  notifications,
  type AutomationDefinition,
  type AutomationRun,
} from "@/db/schema";
import { AppError } from "@/lib/errors";
import { getUserToday } from "@/lib/dates/today";
import { getDayPrefs } from "@/lib/preferences";
import { logger } from "@/lib/logger";
import { emit } from "@/modules/events/emit";
import { withEventContext } from "@/modules/events/context";
import { firstUnmet, type Subject } from "./conditions";
import { executeAction, planAction, summaryWord, type ActionContext } from "./actions";
import { loadSubject } from "./data";
import {
  ACTIONS,
  ACTION_LABELS,
  definitionSchema,
  type ActionType,
  type ConditionType,
} from "./definitions";
import { disableAutomation, isOverRateCap, recordFailure } from "./limits";
import { inputHash } from "./hash";
import { StepError } from "./messages";

// Running one automation run (V3 feature 08 §4, docs/decisions/0021). A run works from the definition it was made with, so an edit
// never changes it half way. Steps are written one by one: a retry resumes at the first one not done, and a step already done
// is never done again (the effects table makes the ones that create something safe to repeat). A run never rolls back.

export type RunOptions = { attempt: number; maxAttempts: number; now?: Date };

async function setStep(
  runId: string,
  idx: number,
  patch: Partial<typeof automationRunSteps.$inferInsert>,
) {
  await db
    .update(automationRunSteps)
    .set(patch)
    .where(and(eq(automationRunSteps.runId, runId), eq(automationRunSteps.idx, idx)));
}

/** Marks every step not yet decided as skipped (the run ended before reaching them). */
async function skipRemaining(runId: string) {
  await db
    .update(automationRunSteps)
    .set({ status: "SKIPPED", endedAt: new Date() })
    .where(
      and(
        eq(automationRunSteps.runId, runId),
        inArray(automationRunSteps.status, ["PENDING", "WAITING_APPROVAL"]),
      ),
    );
}

async function finish(
  run: AutomationRun,
  status: "SUCCEEDED" | "FAILED" | "SKIPPED" | "CANCELLED",
  extra: { skipReason?: string; errorCode?: string; summary?: string } = {},
) {
  await skipRemaining(run.id);
  await db
    .update(automationRuns)
    .set({
      status,
      skipReason: extra.skipReason ?? null,
      errorCode: extra.errorCode ?? null,
      summary: extra.summary?.slice(0, 200) ?? null,
      endedAt: new Date(),
    })
    .where(eq(automationRuns.id, run.id));
}

async function auditRun(run: AutomationRun, changed: number, words: string[]) {
  if (changed === 0) return;
  const effects = await db
    .select({ type: automationEffects.entityType, id: automationEffects.entityId })
    .from(automationEffects)
    .where(
      and(eq(automationEffects.runId, run.id), ne(automationEffects.entityType, "notification")),
    );
  await db
    .insert(auditLog)
    .values({
      userId: run.userId,
      source: "AUTOMATION",
      action: "automation.run",
      entityRefs: [{ type: "automation", id: run.automationId }, ...effects.slice(0, 20)],
      proposalId: `automation:${run.id}`,
      summary: `Automation ${words.join(", ")}.`.slice(0, 200),
    })
    .onConflictDoNothing();
}

export async function runAutomationRun(runId: string, options: RunOptions): Promise<void> {
  const now = options.now ?? new Date();
  const [existing] = await db
    .select()
    .from(automationRuns)
    .where(eq(automationRuns.id, runId))
    .limit(1);
  if (!existing || !["QUEUED", "RUNNING"].includes(existing.status)) return;

  const [automation] = await db
    .select({
      id: automations.id,
      userId: automations.userId,
      name: automations.name,
      enabled: automations.enabled,
      deletedAt: automations.deletedAt,
    })
    .from(automations)
    .where(eq(automations.id, existing.automationId))
    .limit(1);

  const context = {
    correlationId: existing.correlationId,
    causationId: existing.causationId,
    depth: existing.depth + 1,
    source: `AUTOMATION:${existing.automationId}`,
    actorId: null,
  };

  await withEventContext(context, async () => {
    // Claim the run. The first claim also announces it (the event is written with the claim, so it is announced once).
    const claimed = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(automationRuns)
        .set({
          status: "RUNNING",
          retryCount: options.attempt - 1,
          startedAt: existing.startedAt ?? now,
        })
        .where(
          and(eq(automationRuns.id, runId), inArray(automationRuns.status, ["QUEUED", "RUNNING"])),
        )
        .returning();
      if (row && !existing.startedAt) {
        await emit(tx, {
          type: "automation.triggered",
          entity: { type: "automation", id: row.automationId },
          ownerId: row.userId,
          payload: { automationId: row.automationId, runId: row.id },
        });
      }
      return row;
    });
    if (!claimed) return;
    const run = claimed;

    if (!automation || automation.deletedAt || !automation.enabled) {
      await finish(run, "CANCELLED", { skipReason: "AUTOMATION_OFF" });
      return;
    }

    const parsed = definitionSchema.safeParse(run.definition);
    if (!parsed.success) {
      await finish(run, "FAILED", { errorCode: "INVALID_DEFINITION" });
      await recordFailure(automation);
      return;
    }
    const def = run.definition as AutomationDefinition;
    const nConditions = def.conditions.length;

    // The step rows, written once (a retry finds them).
    await db
      .insert(automationRunSteps)
      .values([
        ...def.conditions.map((c, i) => ({ runId, idx: i, kind: "CONDITION", type: c.type })),
        ...def.actions.map((a, i) => ({
          runId,
          idx: nConditions + i,
          kind: "ACTION",
          type: a.type,
        })),
      ])
      .onConflictDoNothing();
    const steps = new Map(
      (
        await db
          .select()
          .from(automationRunSteps)
          .where(eq(automationRunSteps.runId, runId))
          .orderBy(asc(automationRunSteps.idx))
      ).map((s) => [s.idx, s]),
    );

    try {
      const prefs = await getDayPrefs(run.userId);
      const today = getUserToday(prefs, now);

      // The item the run acts on.
      let subject: Subject | null = null;
      if (run.subjectType && run.subjectId) {
        subject = await loadSubject(run.userId, run.subjectType as "task" | "note", run.subjectId);
        if (!subject) {
          await finish(run, "SKIPPED", { skipReason: "ITEM_GONE" });
          return;
        }
      } else if (
        nConditions > 0 ||
        def.actions.some((a) => ACTIONS[a.type as ActionType].needsSubject)
      ) {
        await finish(run, "SKIPPED", { skipReason: "SUBJECT_REQUIRED" });
        return;
      }

      // Conditions.
      const conditionsDone = [...steps.values()]
        .filter((s) => s.kind === "CONDITION")
        .every((s) => s.status === "OK");
      if (!conditionsDone && subject) {
        const unmet = firstUnmet(
          def.conditions as { type: ConditionType; config: unknown }[],
          subject,
          today,
        );
        const upTo = unmet ?? nConditions;
        for (let i = 0; i < upTo; i++)
          await setStep(runId, i, { status: "OK", result: { met: true }, endedAt: now });
        if (unmet !== null) {
          await setStep(runId, unmet, { status: "SKIPPED", result: { met: false }, endedAt: now });
          await finish(run, "SKIPPED", { skipReason: "CONDITIONS_NOT_MET" });
          return;
        }
      }

      // The rate cap: only runs that got this far count, so a busy person is not cut off for runs that did nothing.
      const firstTime = ![...steps.values()].some((s) => s.kind === "ACTION" && s.status === "OK");
      if (firstTime && (await isOverRateCap(run.automationId, run.id, now))) {
        await finish(run, "CANCELLED", { skipReason: "RATE_CAP" });
        await disableAutomation(db, automation, "RATE_CAP");
        return;
      }

      // Actions, in order.
      const words: string[] = [];
      let changed = 0;
      for (const [i, action] of def.actions.entries()) {
        const idx = nConditions + i;
        const step = steps.get(idx);
        if (step?.status === "OK") {
          words.push(summaryWord(action.type as ActionType));
          changed += 1;
          continue;
        }
        const ctx: ActionContext = {
          userId: run.userId,
          automationId: run.automationId,
          runId: run.id,
          stepIdx: idx,
          subject,
          prefs,
          now,
          today,
        };

        if (action.requireApproval) {
          const hash = inputHash(action.type, action.config, subject);
          const [approval] = await db
            .select()
            .from(approvalRequests)
            .where(
              and(
                eq(approvalRequests.userId, run.userId),
                eq(approvalRequests.requesterType, "AUTOMATION"),
                eq(approvalRequests.requesterId, run.id),
                eq(approvalRequests.stepRef, String(idx)),
                eq(approvalRequests.inputHash, hash),
              ),
            )
            .limit(1);
          if (!approval) {
            // What it would do, shown to the owner only (their own data, in their own approval card).
            const plan = await planAction(action.type as ActionType, action.config, ctx);
            await db.transaction(async (tx) => {
              const [created] = await tx
                .insert(approvalRequests)
                .values({
                  userId: run.userId,
                  requesterType: "AUTOMATION",
                  requesterId: run.id,
                  stepRef: String(idx),
                  riskClass: ACTIONS[action.type as ActionType].risk,
                  summary: `“${automation.name.slice(0, 80)}” wants to ${ACTION_LABELS[action.type as ActionType].toLowerCase()}.`,
                  items: [{ type: "plan", label: plan.text.slice(0, 200) }],
                  inputHash: hash,
                })
                .onConflictDoNothing()
                .returning({ id: approvalRequests.id });
              if (created) {
                await tx.insert(notifications).values({
                  userId: run.userId,
                  kind: "AUTOMATION_APPROVAL",
                  resourceType: "AUTOMATION",
                  resourceId: run.automationId,
                });
              }
              await tx
                .update(automationRunSteps)
                .set({ status: "WAITING_APPROVAL" })
                .where(and(eq(automationRunSteps.runId, runId), eq(automationRunSteps.idx, idx)));
              await tx
                .update(automationRuns)
                .set({ status: "WAITING_APPROVAL" })
                .where(eq(automationRuns.id, runId));
            });
            return;
          }
          if (approval.status === "PENDING") {
            await setStep(runId, idx, { status: "WAITING_APPROVAL" });
            await db
              .update(automationRuns)
              .set({ status: "WAITING_APPROVAL" })
              .where(eq(automationRuns.id, runId));
            return;
          }
          if (approval.status === "REJECTED") {
            await finish(run, "CANCELLED", { skipReason: "APPROVAL_REJECTED" });
            return;
          }
          if (approval.status === "EXPIRED") {
            await finish(run, "CANCELLED", { skipReason: "APPROVAL_EXPIRED" });
            return;
          }
          // APPROVED for this exact input: fall through.
        }

        await setStep(runId, idx, { startedAt: now });
        const outcome = await executeAction(action.type as ActionType, action.config, ctx);
        await setStep(runId, idx, {
          status: "OK",
          result: outcome.result,
          errorCode: null,
          endedAt: new Date(),
        });
        words.push(summaryWord(action.type as ActionType));
        changed += 1;
      }

      const summary = `Ran ${changed} ${changed === 1 ? "action" : "actions"}: ${words.join(", ")}.`;
      await finish(run, "SUCCEEDED", { summary });
      await db
        .update(automations)
        .set({ lastRunAt: new Date(), consecutiveFailures: 0 })
        .where(eq(automations.id, run.automationId));
      await auditRun(run, changed, words);
    } catch (error) {
      const code = error instanceof StepError ? error.code : null;
      if (code) {
        await failRun(run, automation, code);
        return;
      }
      // A rule the mutation layer refused will not pass on a retry.
      if (
        error instanceof AppError &&
        (error.code === "VALIDATION_ERROR" || error.code === "NOT_FOUND")
      ) {
        await failRun(run, automation, "UNKNOWN");
        return;
      }
      if (options.attempt >= options.maxAttempts) {
        logger.error("automation run out of retries", { runId });
        await failRun(run, automation, "RETRIES_EXHAUSTED");
        return;
      }
      throw error;
    }
  });
}

async function failRun(
  run: AutomationRun,
  automation: { id: string; userId: string },
  errorCode: string,
) {
  // Which step failed: the first action step that is not done.
  const [failing] = await db
    .select({ idx: automationRunSteps.idx })
    .from(automationRunSteps)
    .where(
      and(
        eq(automationRunSteps.runId, run.id),
        eq(automationRunSteps.kind, "ACTION"),
        inArray(automationRunSteps.status, ["PENDING", "WAITING_APPROVAL"]),
      ),
    )
    .orderBy(asc(automationRunSteps.idx))
    .limit(1);
  if (failing)
    await setStep(run.id, failing.idx, { status: "FAILED", errorCode, endedAt: new Date() });
  await finish(run, "FAILED", { errorCode });
  await db
    .update(automations)
    .set({ lastRunAt: new Date() })
    .where(eq(automations.id, automation.id));
  await recordFailure(automation);
}
