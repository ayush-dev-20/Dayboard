import "server-only";
import type { EntityType, EventType } from "./catalogue";
import { SkipDelivery } from "./retry";
import { resolveAccess, can } from "@/modules/permissions/access";
import type { Action, ResourceType } from "@/modules/permissions/types";

// The consumer registry (V3 feature 07 §5). A consumer names the event types it wants and a handler. It gets each event at
// least once, so the handler must be idempotent: do the work under `ctx.idempotencyKey`, or make doing it twice harmless.
// Feature 08's `automation.match` registers here; nothing in the app consumes events yet.

export type EventRecord = {
  seq: number;
  id: string;
  type: EventType;
  schemaVersion: number;
  occurredAt: Date;
  ownerId: string;
  actorId: string | null;
  source: string;
  entityType: EntityType;
  entityId: string;
  payload: Record<string, unknown>;
  correlationId: string;
  causationId: string | null;
  depth: number;
};

export type ConsumerContext = {
  event: EventRecord;
  /** `event.id:consumer`: the key to store an effect under so a second delivery does nothing. */
  idempotencyKey: string;
  /** 1 on the first try. */
  attempt: number;
  /** Logs with the event's correlation id. Never pass content. */
  log: (message: string, extra?: Record<string, unknown>) => void;
  /**
   * Re-checks, now, that this person may do `action` (default `read`) to the event's entity. Throws `SkipDelivery` if not:
   * a person whose access was removed after the event never receives anything because of it. Events that are not about
   * a task, todo, note or project (a comment, an account) have no entity to check and pass.
   */
  requireAccess: (userId: string, action?: Action) => Promise<void>;
};

export type Consumer = {
  name: string;
  types: readonly EventType[];
  handle: (event: EventRecord, ctx: ConsumerContext) => Promise<void>;
  /** Total attempts before the delivery is dead-lettered. Default: `EVENT_MAX_ATTEMPTS`. */
  maxAttempts?: number;
};

const NAME = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*)+$/;
const registry = new Map<string, Consumer>();

export function registerConsumer(consumer: Consumer): void {
  if (!NAME.test(consumer.name))
    throw new Error(`Consumer names look like "automation.match": ${consumer.name}`);
  if (consumer.types.length === 0) throw new Error(`Consumer ${consumer.name} wants no events`);
  if (registry.has(consumer.name))
    throw new Error(`Consumer ${consumer.name} is already registered`);
  registry.set(consumer.name, consumer);
}

export function findConsumer(name: string): Consumer | undefined {
  return registry.get(name);
}

export function consumersFor(type: EventType): Consumer[] {
  return [...registry.values()].filter((c) => c.types.includes(type));
}

export function listConsumers(): Consumer[] {
  return [...registry.values()];
}

/** For tests: forget a consumer so a file can register its own. */
export function unregisterConsumer(name: string): void {
  registry.delete(name);
}

const RESOURCE_OF: Partial<Record<EntityType, ResourceType>> = {
  task: "TASK",
  todo: "TODO",
  note: "NOTE",
  project: "PROJECT",
};

export function accessChecker(event: EventRecord): ConsumerContext["requireAccess"] {
  return async (userId, action = "read") => {
    const resource = RESOURCE_OF[event.entityType];
    if (!resource) return;
    const access = await resolveAccess(userId, resource, event.entityId);
    if (access.role === null || !can(access, resource, action))
      throw new SkipDelivery("ACCESS_REVOKED");
  };
}
