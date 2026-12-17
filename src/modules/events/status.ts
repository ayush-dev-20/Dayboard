import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import { DISPATCHER } from "./dispatch";

// What an operator wants to know about the event log (V3 feature 07 §7): counts by status per consumer, how old the oldest
// waiting delivery is, how many are dead, and how far behind the dispatcher is. Counts and ages only, never content.
// Feature 13's admin page reads this; until then `pnpm events:status` prints it.

export type EventStatus = {
  events: number;
  /** Events written but not yet fanned out (older than the cursor's position, or still held back by a running transaction). */
  undispatched: number;
  /** Seconds since the oldest event that has not been fanned out was written; 0 when there is none. */
  dispatchLagSeconds: number;
  consumers: {
    consumer: string;
    pending: number;
    running: number;
    failed: number;
    done: number;
    skipped: number;
    dead: number;
    oldestWaitingSeconds: number;
  }[];
};

export async function eventStatus(): Promise<EventStatus> {
  const [totals] = (await db.execute(sql`
    select
      (select count(*) from domain_events)::int as events,
      (select count(*) from domain_events e, event_cursors c
        where c.name = ${DISPATCHER} and (e.tx_id, e.seq) > (c.last_tx_id, c.last_seq))::int as undispatched,
      coalesce((select extract(epoch from now() - min(e.occurred_at)) from domain_events e, event_cursors c
        where c.name = ${DISPATCHER} and (e.tx_id, e.seq) > (c.last_tx_id, c.last_seq)), 0)::int as lag
  `)) as unknown as { events: number; undispatched: number; lag: number }[];

  const rows = (await db.execute(sql`
    select consumer,
      count(*) filter (where status = 'PENDING')::int as pending,
      count(*) filter (where status = 'RUNNING')::int as running,
      count(*) filter (where status = 'FAILED')::int as failed,
      count(*) filter (where status = 'DONE')::int as done,
      count(*) filter (where status = 'SKIPPED')::int as skipped,
      count(*) filter (where status = 'DEAD')::int as dead,
      coalesce(extract(epoch from now() - min(created_at) filter (where status in ('PENDING', 'RUNNING', 'FAILED'))), 0)::int
        as oldest
    from event_deliveries
    group by consumer
    order by consumer
  `)) as unknown as (Omit<EventStatus["consumers"][number], "oldestWaitingSeconds"> & {
    oldest: number;
  })[];

  return {
    events: totals?.events ?? 0,
    undispatched: totals?.undispatched ?? 0,
    dispatchLagSeconds: totals?.lag ?? 0,
    consumers: rows.map(({ oldest, ...rest }) => ({ ...rest, oldestWaitingSeconds: oldest })),
  };
}

/**
 * Puts a dead delivery back in the queue (V3 feature 07 §7), for an operator who has fixed the cause. It runs again from
 * attempt 1. Replaying never writes a new event: only this delivery runs again. Returns false when there is no dead delivery
 * for that pair.
 */
export async function retryDelivery(eventId: string, consumer: string): Promise<boolean> {
  const rows = (await db.execute(sql`
    update event_deliveries
    set status = 'PENDING', attempts = 0, next_attempt_at = now(), done_at = null, last_error_code = null
    where event_id = ${eventId}::uuid and consumer = ${consumer} and status = 'DEAD'
    returning 1
  `)) as unknown as unknown[];
  return rows.length > 0;
}
