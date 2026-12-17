import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { automationRuns, automations } from "@/db/schema";
import { enqueue } from "@/lib/jobs/enqueue";
import { MAX_EVENT_DEPTH, type EventType } from "@/modules/events/catalogue";
import type { EventRecord } from "@/modules/events/consumers";
import { TRIGGERS } from "./definitions";

// `automation.match` (V3 feature 08 §4): the feature 07 consumer that turns an event into runs. It finds the owner's enabled
// automations for the event's type, and for each makes one run (`(automation, event)` is unique, so a second delivery makes
// nothing) and queues the job that runs it. It does not check conditions: the run does, against fresh data, and records why
// it was skipped. An automation never reacts to an event it caused, and a chain of automations stops at the depth limit.

export const MATCH_EVENT_TYPES = Object.values(TRIGGERS)
  .map((t) => t.event)
  .filter((e): e is NonNullable<typeof e> => e !== null) as EventType[];

export const RUN_MAX_ATTEMPTS = 4;

export async function matchEvent(event: EventRecord): Promise<{ runs: number; skipped: number }> {
  const candidates = await db
    .select()
    .from(automations)
    .where(
      and(
        eq(automations.userId, event.ownerId),
        eq(automations.enabled, true),
        isNull(automations.deletedAt),
        sql`${automations.trigger}->>'type' = ${event.type}`,
      ),
    );
  let runs = 0;
  let skipped = 0;
  const subjectType =
    event.entityType === "task" || event.entityType === "note" ? event.entityType : null;
  for (const automation of candidates) {
    // Never react to itself.
    if (event.source === `AUTOMATION:${automation.id}`) continue;
    // What it would write would be one hop deeper than the log accepts: record that, and do nothing.
    const tooDeep = event.depth + 1 > MAX_EVENT_DEPTH;
    await db.transaction(async (tx) => {
      const [run] = await tx
        .insert(automationRuns)
        .values({
          automationId: automation.id,
          automationVersion: automation.version,
          userId: automation.userId,
          eventId: event.id,
          correlationId: event.correlationId,
          causationId: event.id,
          depth: event.depth,
          subjectType,
          subjectId: subjectType ? event.entityId : null,
          definition: {
            trigger: automation.trigger,
            conditions: automation.conditions,
            actions: automation.actions,
          },
          status: tooDeep ? "SKIPPED" : "QUEUED",
          skipReason: tooDeep ? "DEPTH_LIMIT" : null,
          endedAt: tooDeep ? new Date() : null,
        })
        .onConflictDoNothing()
        .returning({ id: automationRuns.id });
      if (!run) return; // delivered before
      if (tooDeep) {
        skipped += 1;
        return;
      }
      await enqueue(tx, {
        type: "automation.run",
        payload: { runId: run.id },
        userId: automation.userId,
        dedupeKey: `automation.run:${run.id}`,
        maxAttempts: RUN_MAX_ATTEMPTS,
        correlationId: event.correlationId,
      });
      runs += 1;
    });
  }
  return { runs, skipped };
}
