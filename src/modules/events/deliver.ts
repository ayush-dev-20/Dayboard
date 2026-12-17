import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { domainEvents, eventDeliveries } from "@/db/schema";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { isEventType } from "./catalogue";
import { accessChecker, findConsumer, type EventRecord } from "./consumers";
import { withEventContext } from "./context";
import {
  DELIVERY_LEASE_MS,
  deliveryBackoffMs,
  errorCodeOf,
  HANDLER_TIMEOUT_MS,
  PermanentError,
  SkipDelivery,
} from "./retry";

// Delivery (V3 feature 07 §5). Claims due deliveries with SKIP LOCKED, runs the consumer's handler, records the outcome.
// One consumer failing never touches another, and nothing here runs inside a web request.
//
// Order: a consumer is not given event N+1 of an entity while N is still pending, running or waiting to retry (it is dead,
// done or skipped only when N has been dealt with). There is no order across entities.

export type Delivered = { done: number; failed: number; dead: number; skipped: number };

type Claimed = { event_id: string; consumer: string; attempts: number };

/** Takes up to `limit` due deliveries, oldest first, and marks them running with a lease. */
export async function claimDeliveries(limit: number): Promise<Claimed[]> {
  return (await db.execute(sql`
    with due as (
      select d.event_id, d.consumer
      from event_deliveries d
      join domain_events e on e.id = d.event_id
      where d.status in ('PENDING', 'FAILED', 'RUNNING')
        and d.next_attempt_at <= now()
        and not exists (
          select 1
          from event_deliveries p
          join domain_events pe on pe.id = p.event_id
          where p.consumer = d.consumer
            and pe.entity_type = e.entity_type
            and pe.entity_id = e.entity_id
            and pe.seq < e.seq
            and p.status in ('PENDING', 'RUNNING', 'FAILED')
        )
      order by e.seq
      limit ${limit}
      for update of d skip locked
    )
    update event_deliveries d
    set status = 'RUNNING',
        attempts = d.attempts + 1,
        next_attempt_at = now() + make_interval(secs => ${DELIVERY_LEASE_MS / 1000})
    from due
    where d.event_id = due.event_id and d.consumer = due.consumer
    returning d.event_id, d.consumer, d.attempts
  `)) as unknown as Claimed[];
}

async function settle(
  claim: Claimed,
  values: Partial<typeof eventDeliveries.$inferInsert>,
): Promise<void> {
  // Guarded by the attempt number: a worker that was too slow cannot overwrite a delivery someone else has taken since.
  await db
    .update(eventDeliveries)
    .set(values)
    .where(
      and(
        eq(eventDeliveries.eventId, claim.event_id),
        eq(eventDeliveries.consumer, claim.consumer),
        eq(eventDeliveries.status, "RUNNING"),
        eq(eventDeliveries.attempts, claim.attempts),
      ),
    );
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("TIMEOUT")), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** Runs one claimed delivery and records what happened. */
async function run(claim: Claimed, event: EventRecord, outcome: Delivered): Promise<void> {
  const consumer = findConsumer(claim.consumer);
  if (!consumer) {
    // A consumer this release does not have (a newer release registered it). Put it back, uncounted, for that release.
    await settle(claim, {
      status: "PENDING",
      attempts: claim.attempts - 1,
      nextAttemptAt: new Date(Date.now() + 60_000),
      lastErrorCode: "NO_CONSUMER",
    });
    return;
  }

  const maxAttempts = consumer.maxAttempts ?? env.EVENT_MAX_ATTEMPTS;
  const log = (message: string, extra: Record<string, unknown> = {}) =>
    logger.info(message, {
      consumer: consumer.name,
      eventId: event.id,
      type: event.type,
      correlationId: event.correlationId,
      ...extra,
    });

  try {
    // What the handler writes is a consequence of this event: it carries the correlation id and one more hop of depth.
    await withEventContext(
      {
        correlationId: event.correlationId,
        causationId: event.id,
        depth: event.depth + 1,
        source: `CONSUMER:${consumer.name}`,
        actorId: null,
      },
      () =>
        withTimeout(
          consumer.handle(event, {
            event,
            idempotencyKey: `${event.id}:${consumer.name}`,
            attempt: claim.attempts,
            log,
            requireAccess: accessChecker(event),
          }),
          HANDLER_TIMEOUT_MS,
        ),
    );
    await settle(claim, { status: "DONE", doneAt: new Date(), lastErrorCode: null });
    outcome.done += 1;
  } catch (error) {
    const code =
      error instanceof Error && error.message === "TIMEOUT" ? "TIMEOUT" : errorCodeOf(error);
    if (error instanceof SkipDelivery) {
      await settle(claim, { status: "SKIPPED", doneAt: new Date(), lastErrorCode: code });
      outcome.skipped += 1;
      return;
    }
    if (error instanceof PermanentError || claim.attempts >= maxAttempts) {
      await settle(claim, { status: "DEAD", doneAt: new Date(), lastErrorCode: code });
      logger.warn("event delivery is dead", {
        consumer: consumer.name,
        eventId: event.id,
        type: event.type,
        correlationId: event.correlationId,
        errorCode: code,
        attempts: claim.attempts,
      });
      outcome.dead += 1;
      return;
    }
    await settle(claim, {
      status: "FAILED",
      nextAttemptAt: new Date(Date.now() + deliveryBackoffMs(claim.attempts)),
      lastErrorCode: code,
    });
    log("event delivery failed, will retry", { errorCode: code, attempt: claim.attempts });
    outcome.failed += 1;
  }
}

/** Claims and runs due deliveries until none are left or the deadline passes. */
export async function deliverDue(deadline: number, batch = 20): Promise<Delivered> {
  const outcome: Delivered = { done: 0, failed: 0, dead: 0, skipped: 0 };
  while (Date.now() < deadline) {
    const claimed = await claimDeliveries(batch);
    if (claimed.length === 0) break;

    const rows = await db
      .select()
      .from(domainEvents)
      .where(
        inArray(
          domainEvents.id,
          claimed.map((c) => c.event_id),
        ),
      );
    const byId = new Map(rows.map((row) => [row.id, row]));

    for (const claim of claimed) {
      const row = byId.get(claim.event_id);
      if (!row || !isEventType(row.type)) {
        await settle(claim, {
          status: "SKIPPED",
          doneAt: new Date(),
          lastErrorCode: "UNKNOWN_EVENT",
        });
        outcome.skipped += 1;
        continue;
      }
      const event: EventRecord = {
        seq: row.seq,
        id: row.id,
        type: row.type,
        schemaVersion: row.schemaVersion,
        occurredAt: row.occurredAt,
        ownerId: row.ownerId,
        actorId: row.actorId,
        source: row.source,
        entityType: row.entityType as EventRecord["entityType"],
        entityId: row.entityId,
        payload: row.payload,
        correlationId: row.correlationId,
        causationId: row.causationId,
        depth: row.depth,
      };
      await run(claim, event, outcome);
    }
  }
  return outcome;
}
