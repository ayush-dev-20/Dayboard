import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import { eventDeliveries } from "@/db/schema";
import { isEventType } from "./catalogue";
import { consumersFor } from "./consumers";

// Fan-out (V3 feature 07 §5, docs/decisions/0020): read the events written since the last run and give each subscribed
// consumer one `PENDING` delivery. The cursor row is locked for the whole step, so two dispatchers never both fan out, and
// `ON CONFLICT DO NOTHING` on the delivery key makes a repeat harmless anyway.
//
// "Since the last run" is a position in `(tx_id, seq)`, and only events from transactions older than every running one are
// read. A bigserial is taken when a row is inserted but transactions commit in another order, so reading by `seq` alone
// could pass an event that has not committed yet and never see it again.

export const DISPATCHER = "dispatch";
const BATCH = 500;

type Read = { seq: string; id: string; type: string; tx_id: string };

/** Fans out one batch. Returns how many events it passed over, so the caller can loop until it reaches the end. */
export async function dispatchBatch(
  limit = BATCH,
): Promise<{ events: number; deliveries: number }> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`insert into event_cursors (name) values (${DISPATCHER}) on conflict (name) do nothing`,
    );
    const [cursor] = (await tx.execute(
      sql`select last_tx_id::text as tx_id, last_seq::text as seq from event_cursors where name = ${DISPATCHER} for update`,
    )) as unknown as { tx_id: string; seq: string }[];
    if (!cursor) return { events: 0, deliveries: 0 };

    const rows = (await tx.execute(sql`
      select seq::text as seq, id, type, tx_id::text as tx_id
      from domain_events
      where (tx_id, seq) > (${cursor.tx_id}::xid8, ${cursor.seq}::bigint)
        and tx_id < pg_snapshot_xmin(pg_current_snapshot())
      order by tx_id, seq
      limit ${limit}
    `)) as unknown as Read[];
    if (rows.length === 0) return { events: 0, deliveries: 0 };

    const values: { eventId: string; consumer: string }[] = [];
    for (const row of rows) {
      // A type this release does not know (a newer release wrote it) is passed over; its consumers live in that release.
      if (!isEventType(row.type)) continue;
      for (const consumer of consumersFor(row.type)) {
        values.push({ eventId: row.id, consumer: consumer.name });
      }
    }
    for (let i = 0; i < values.length; i += 500) {
      await tx
        .insert(eventDeliveries)
        .values(values.slice(i, i + 500))
        .onConflictDoNothing();
    }

    const last = rows[rows.length - 1]!;
    await tx.execute(sql`
      update event_cursors set last_tx_id = ${last.tx_id}::xid8, last_seq = ${last.seq}::bigint
      where name = ${DISPATCHER}
    `);
    return { events: rows.length, deliveries: values.length };
  });
}

/** Fans out everything that is ready, in batches. */
export async function dispatchAll(
  maxBatches = 20,
): Promise<{ events: number; deliveries: number }> {
  const total = { events: 0, deliveries: 0 };
  for (let i = 0; i < maxBatches; i++) {
    const step = await dispatchBatch();
    total.events += step.events;
    total.deliveries += step.deliveries;
    if (step.events < BATCH) break;
  }
  return total;
}
