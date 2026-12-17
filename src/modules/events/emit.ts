import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { ZodError } from "zod";
import type { Tx } from "@/db/executor";
import { domainEvents } from "@/db/schema";
import { logger } from "@/lib/logger";
import {
  CATALOGUE,
  isEventType,
  MAX_EVENT_DEPTH,
  type EntityType,
  type EventType,
  type PayloadOf,
} from "./catalogue";
import { currentEventContext } from "./context";

// Writing an event (V3 feature 07 §4, docs/decisions/0020). It takes a **transaction** handle: the bare client is a type
// error, so an event can only be written together with the change it announces, and a rollback removes both.

export type NewEvent<T extends EventType> = {
  type: T;
  entity: { type: (typeof CATALOGUE)[T]["entity"]; id: string };
  /** Whose workspace the entity belongs to. */
  ownerId: string;
  /** Who did it. Left out, it comes from the context (the signed-in person), or is null for the system. */
  actorId?: string | null;
  payload: PayloadOf<T>;
};

export type EmitResult =
  { emitted: true; id: string } | { emitted: false; reason: "DEPTH" | "COALESCED" };

/** `note.updated` is written at most once per note in this window (V3 feature 07 §3). */
export const NOTE_UPDATED_WINDOW_MINUTES = 5;

let loopGuardHitCount = 0;
/** How many events the loop guard has refused since this process started (a metric for feature 13). */
export const loopGuardHits = () => loopGuardHitCount;

export async function emit<T extends EventType>(tx: Tx, event: NewEvent<T>): Promise<EmitResult> {
  if (!isEventType(event.type)) throw new Error(`Unknown event type ${String(event.type)}`);
  const entry = CATALOGUE[event.type];
  if (entry.entity !== event.entity.type) {
    throw new Error(`Event ${event.type} belongs to a ${entry.entity}, not a ${event.entity.type}`);
  }

  let payload: unknown;
  try {
    payload = entry.payload.parse(event.payload);
  } catch (error) {
    // Which fields, never their values: a payload must not reach the logs.
    const fields = error instanceof ZodError ? error.issues.map((i) => i.path.join(".")) : [];
    throw new Error(`Invalid payload for ${event.type} (${fields.join(", ") || "unknown field"})`);
  }

  const ctx = currentEventContext();
  const depth = ctx?.depth ?? 0;
  if (depth > MAX_EVENT_DEPTH) {
    loopGuardHitCount += 1;
    logger.warn("event refused: chain too deep", {
      type: event.type,
      depth,
      correlationId: ctx?.correlationId,
    });
    return { emitted: false, reason: "DEPTH" };
  }

  if (event.type === "note.updated") {
    // The note row was just updated in this transaction, which holds its lock: a concurrent save waits, then sees our event.
    const [recent] = await tx
      .select({ seq: domainEvents.seq })
      .from(domainEvents)
      .where(
        and(
          eq(domainEvents.entityType, "note"),
          eq(domainEvents.entityId, event.entity.id),
          eq(domainEvents.type, "note.updated"),
          sql`${domainEvents.occurredAt} > now() - make_interval(mins => ${NOTE_UPDATED_WINDOW_MINUTES})`,
        ),
      )
      .orderBy(desc(domainEvents.seq))
      .limit(1);
    if (recent) return { emitted: false, reason: "COALESCED" };
  }

  // The sync push opens its own context with source SYNC, so a change a device is catching up on is marked as such.
  const source = ctx?.source ?? "SYSTEM";
  const [row] = await tx
    .insert(domainEvents)
    .values({
      type: event.type,
      schemaVersion: entry.schemaVersion,
      ownerId: event.ownerId,
      actorId: event.actorId !== undefined ? event.actorId : (ctx?.actorId ?? null),
      source,
      entityType: event.entity.type as EntityType,
      entityId: event.entity.id,
      payload: payload as Record<string, unknown>,
      correlationId: ctx?.correlationId ?? crypto.randomUUID(),
      causationId: ctx?.causationId ?? null,
      depth,
    })
    .returning({ id: domainEvents.id });
  if (!row) throw new Error("Event was not written");
  return { emitted: true, id: row.id };
}
