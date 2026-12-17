import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
// Relative imports: drizzle-kit loads this file without the `@/` alias.
import { uuidv7 } from "../../lib/ids";
import { user } from "./auth";

// Domain events and the outbox (V3 feature 07, docs/decisions/0020). The event row is the outbox record: written
// in the transaction of the change, never edited. Payloads hold ids and small facts only, never content.
// The triggers that make the log append-only and the prune function are in migration 0030.

export const DELIVERY_STATUSES = [
  "PENDING",
  "RUNNING",
  "DONE",
  "FAILED",
  "DEAD",
  "SKIPPED",
] as const;

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

/** Postgres's 64-bit transaction id. Read and compared in SQL only; the app never needs the value. */
const xid8 = customType<{ data: string; driverData: string }>({
  dataType: () => "xid8",
});

export const domainEvents = pgTable(
  "domain_events",
  {
    // The global order of insertion. Used to page and to order one entity's events, never across entities.
    seq: bigserial("seq", { mode: "number" }).primaryKey(),
    id: uuid("id")
      .notNull()
      .unique()
      .$defaultFn(() => uuidv7()),
    type: text("type").notNull(),
    schemaVersion: smallint("schema_version").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    // Whose workspace the entity belongs to.
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // Who did it: the owner, a collaborator, or null for the system. Nulled when that person's account is deleted.
    actorId: uuid("actor_id").references(() => user.id, { onDelete: "set null" }),
    // USER, SYNC, SYSTEM, AUTOMATION:{id} or AGENT:{runId}.
    source: text("source").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    payload: jsonb("payload").notNull().$type<Record<string, unknown>>(),
    correlationId: uuid("correlation_id").notNull(),
    causationId: uuid("causation_id"),
    // 0 for a person's action, +1 per automation or agent hop. `emit` refuses past 3.
    depth: smallint("depth").notNull().default(0),
    // The writing transaction. The dispatcher reads only events older than every running transaction, so a late
    // commit can never be skipped (ADR 0020).
    txId: xid8("tx_id")
      .notNull()
      .default(sql`pg_current_xact_id()`),
  },
  (t) => [
    index("domain_events_owner_type_idx").on(t.ownerId, t.type, t.occurredAt.desc()),
    index("domain_events_entity_idx").on(t.entityType, t.entityId, t.seq),
    index("domain_events_dispatch_idx").on(t.txId, t.seq),
    check("domain_events_depth", sql`${t.depth} >= 0`),
  ],
);

export const eventDeliveries = pgTable(
  "event_deliveries",
  {
    eventId: uuid("event_id")
      .notNull()
      .references(() => domainEvents.id, { onDelete: "cascade" }),
    // A registered consumer name, for example `automation.match`.
    consumer: text("consumer").notNull(),
    status: text("status").notNull().default("PENDING"),
    attempts: integer("attempts").notNull().default(0),
    // When a pending or failed delivery is next due, and (while RUNNING) when the claim lapses.
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    // A code, never text taken from the payload.
    lastErrorCode: text("last_error_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    doneAt: timestamp("done_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.eventId, t.consumer] }),
    index("event_deliveries_due_idx").on(t.status, t.nextAttemptAt),
    check("event_deliveries_status", sql`${t.status} in (${list(DELIVERY_STATUSES)})`),
    check("event_deliveries_attempts", sql`${t.attempts} >= 0`),
  ],
);

// The dispatcher's place in the log: the last (tx_id, seq) it fanned out. One row per dispatcher name.
export const eventCursors = pgTable("event_cursors", {
  name: text("name").primaryKey(),
  lastTxId: xid8("last_tx_id")
    .notNull()
    .default(sql`'0'::xid8`),
  lastSeq: bigint("last_seq", { mode: "number" }).notNull().default(0),
});
