import "server-only";
import { and, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { approvalRequests, automationRuns, automations } from "@/db/schema";
import { enqueue } from "@/lib/jobs/enqueue";
import { getDayPrefs } from "@/lib/preferences";
import { uuidv7 } from "@/lib/ids";
import { logger } from "@/lib/logger";
import { disableAutomation } from "./limits";
import { RUN_MAX_ATTEMPTS } from "./match";
import { expireAgentPlans } from "@/modules/agents/approvals";
import { definitionSchema, scheduleConfig } from "./definitions";
import { isMissed, nextWindow } from "./schedule";

// `automation.scan` (every minute): fires schedule automations that are due, and expires approvals nobody answered.
// One indexed query finds the due schedules. Each is done in its own transaction with `FOR UPDATE SKIP LOCKED`, and the run's
// `(automation, window)` key is unique, so two workers make one run between them.

export async function scanSchedules(now: Date): Promise<{ fired: number; missed: number }> {
  let fired = 0;
  let missed = 0;
  const due = await db
    .select({ id: automations.id })
    .from(automations)
    .where(
      and(
        eq(automations.enabled, true),
        isNull(automations.deletedAt),
        lte(automations.nextRunAt, now),
        sql`${automations.trigger}->>'type' = 'schedule'`,
      ),
    )
    .limit(100);
  for (const { id } of due) {
    await db.transaction(async (tx) => {
      const rows = await tx.execute<{ id: string }>(
        sql`select id from automations where id = ${id} and enabled and deleted_at is null and next_run_at <= ${now.toISOString()} for update skip locked`,
      );
      if (rows.length === 0) return;
      const [automation] = await tx
        .select()
        .from(automations)
        .where(eq(automations.id, id))
        .limit(1);
      if (!automation?.nextRunAt) return;
      const config = scheduleConfig.safeParse(automation.trigger.config);
      const valid = definitionSchema.safeParse({
        trigger: automation.trigger,
        conditions: automation.conditions,
        actions: automation.actions,
      });
      if (!config.success || !valid.success) {
        await disableAutomation(tx, automation, "INVALID");
        return;
      }
      const { timezone } = await getDayPrefs(automation.userId);
      const windowAt = automation.nextRunAt;
      const window = `${windowAt.toLocaleDateString("en-CA", { timeZone: timezone })}T${config.data.time}`;
      const late = isMissed(windowAt, now);
      const correlationId = uuidv7();
      const [run] = await tx
        .insert(automationRuns)
        .values({
          automationId: automation.id,
          automationVersion: automation.version,
          userId: automation.userId,
          correlationId,
          depth: 0,
          scheduleWindow: window,
          definition: {
            trigger: automation.trigger,
            conditions: automation.conditions,
            actions: automation.actions,
          },
          status: late ? "SKIPPED" : "QUEUED",
          skipReason: late ? "MISSED_WINDOW" : null,
          endedAt: late ? now : null,
        })
        .onConflictDoNothing()
        .returning({ id: automationRuns.id });
      if (run && !late) {
        await enqueue(tx, {
          type: "automation.run",
          payload: { runId: run.id },
          userId: automation.userId,
          dedupeKey: `automation.run:${run.id}`,
          maxAttempts: RUN_MAX_ATTEMPTS,
          correlationId,
        });
        fired += 1;
      } else if (run) {
        missed += 1;
      }
      await tx
        .update(automations)
        .set({ nextRunAt: nextWindow(config.data, timezone, now).at })
        .where(eq(automations.id, automation.id));
    });
  }
  return { fired, missed };
}

/** Approvals older than their expiry become EXPIRED, and the run waiting on one is cancelled. */
export async function expireApprovals(now: Date): Promise<number> {
  const expired = await db
    .update(approvalRequests)
    .set({ status: "EXPIRED", decidedAt: now })
    .where(and(eq(approvalRequests.status, "PENDING"), lte(approvalRequests.expiresAt, now)))
    .returning({
      approvalId: approvalRequests.id,
      requesterType: approvalRequests.requesterType,
      requesterId: approvalRequests.requesterId,
    });
  const agentApprovals = expired.filter((e) => e.requesterType === "AGENT");
  if (agentApprovals.length > 0) {
    await expireAgentPlans(
      agentApprovals.map((e) => ({ id: e.approvalId, requesterId: e.requesterId })),
    );
  }
  const runIds = expired.filter((e) => e.requesterType === "AUTOMATION").map((e) => e.requesterId);
  if (runIds.length > 0) {
    await db
      .update(automationRuns)
      .set({ status: "CANCELLED", skipReason: "APPROVAL_EXPIRED", endedAt: now })
      .where(
        and(inArray(automationRuns.id, runIds), eq(automationRuns.status, "WAITING_APPROVAL")),
      );
  }
  if (expired.length > 0) logger.info("approvals expired", { count: expired.length });
  return expired.length;
}
