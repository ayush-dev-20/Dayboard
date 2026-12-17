import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import { env } from "@/lib/env";

// Retention (V3 feature 07 §7). Events older than `EVENT_RETENTION_DAYS` go, with their deliveries (cascade). The delete
// goes through `prune_domain_events`, the one door the append-only trigger leaves open. Finished deliveries (done or
// skipped) are kept 30 days, dead ones 30 days for inspection.

export const FINISHED_DELIVERY_DAYS = 30;
export const DEAD_DELIVERY_DAYS = 30;

export type Pruned = { events: number; deliveries: number };

export async function pruneEvents(retentionDays = env.EVENT_RETENTION_DAYS): Promise<Pruned> {
  const [events] = (await db.execute(
    sql`select prune_domain_events(${retentionDays}::integer) as removed`,
  )) as unknown as { removed: number }[];
  const deliveries = (await db.execute(sql`
    delete from event_deliveries
    where (status in ('DONE', 'SKIPPED') and done_at < now() - make_interval(days => ${FINISHED_DELIVERY_DAYS}))
       or (status = 'DEAD' and done_at < now() - make_interval(days => ${DEAD_DELIVERY_DAYS}))
    returning 1
  `)) as unknown as unknown[];
  return { events: events?.removed ?? 0, deliveries: deliveries.length };
}
