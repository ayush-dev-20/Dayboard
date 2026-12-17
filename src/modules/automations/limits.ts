import "server-only";
import { and, eq, gt, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/db/client";
import type { Executor } from "@/db/executor";
import { automationRuns, automations, notifications } from "@/db/schema";
import { logger } from "@/lib/logger";
import { FAILURE_LIMIT, overRateCap } from "./schedule";

// The safety limits (V3 feature 08 §5): too many runs, too many failures in a row. Both switch the automation off and tell the
// owner, so a runaway automation costs a person a notification, not their workspace.

export type DisableReason = "USER" | "RATE_CAP" | "REPEATED_FAILURE" | "INVALID";

/** Turns an automation off and (unless the person did it) tells them. Safe to call twice. */
export async function disableAutomation(
  executor: Executor,
  automation: { id: string; userId: string },
  reason: DisableReason,
): Promise<void> {
  const [changed] = await executor
    .update(automations)
    .set({ enabled: false, disabledReason: reason, nextRunAt: null })
    .where(and(eq(automations.id, automation.id), eq(automations.enabled, true)))
    .returning({ id: automations.id });
  if (!changed || reason === "USER") return;
  await executor.insert(notifications).values({
    userId: automation.userId,
    kind: "AUTOMATION_DISABLED",
    resourceType: "AUTOMATION",
    resourceId: automation.id,
  });
  logger.warn("automation turned off", { automationId: automation.id, reason });
}

/** Runs that really acted (they passed their conditions), not counting `exceptRunId`, in the last hour and the last day. */
export async function recentActiveRuns(
  automationId: string,
  exceptRunId: string,
  now: Date,
): Promise<{ hour: number; day: number }> {
  const since = (ms: number) => new Date(now.getTime() - ms);
  const active = inArray(automationRuns.status, [
    "RUNNING",
    "WAITING_APPROVAL",
    "SUCCEEDED",
    "FAILED",
  ]);
  const count = async (from: Date) => {
    const [row] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.automationId, automationId),
          ne(automationRuns.id, exceptRunId),
          active,
          gt(automationRuns.createdAt, from),
        ),
      );
    return row?.n ?? 0;
  };
  return { hour: await count(since(3_600_000)), day: await count(since(86_400_000)) };
}

export async function isOverRateCap(automationId: string, runId: string, now: Date) {
  const { hour, day } = await recentActiveRuns(automationId, runId, now);
  return overRateCap(hour, day);
}

/** Counts one more failed run in a row; five switch the automation off. Returns true if it was switched off. */
export async function recordFailure(automation: { id: string; userId: string }): Promise<boolean> {
  const [row] = await db
    .update(automations)
    .set({ consecutiveFailures: sql`${automations.consecutiveFailures} + 1` })
    .where(eq(automations.id, automation.id))
    .returning({ n: automations.consecutiveFailures });
  if (row && row.n >= FAILURE_LIMIT) {
    await disableAutomation(db, automation, "REPEATED_FAILURE");
    return true;
  }
  return false;
}
