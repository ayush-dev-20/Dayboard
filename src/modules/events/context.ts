import { AsyncLocalStorage } from "node:async_hooks";
import { uuidv7 } from "@/lib/ids";

// The ambient facts every event carries (V3 feature 07 §4 and §6): which request, job or run caused it, who did it, how it
// was started, and how many automation hops deep it is. `runAction` opens one for each Server Action, the job runner for
// each job, and the sync push for each batch. Code that runs outside any of them emits as the system, with a new id.

export type EventContext = {
  correlationId: string;
  /** The person acting, when known (filled in by `requireUser`). Null is the system. */
  actorId: string | null;
  /** USER, SYNC, SYSTEM, AUTOMATION:{id} or AGENT:{runId}. */
  source: string;
  /** 0 for a person's action; +1 per automation or agent hop. */
  depth: number;
  /** The event that caused this work (automations), for tracing a chain. */
  causationId: string | null;
};

const store = new AsyncLocalStorage<EventContext>();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A request or job id as a correlation id: the value itself when it is a UUID, otherwise a new one. */
export function correlationIdFrom(value: string | null | undefined): string {
  return value && UUID.test(value) ? value.toLowerCase() : uuidv7();
}

export function currentEventContext(): EventContext | undefined {
  return store.getStore();
}

/** Runs `work` with these facts; anything left out is inherited from the surrounding context, or defaulted. */
export function withEventContext<T>(init: Partial<EventContext>, work: () => T): T {
  const parent = store.getStore();
  const next: EventContext = {
    correlationId: init.correlationId ?? parent?.correlationId ?? uuidv7(),
    actorId: init.actorId !== undefined ? init.actorId : (parent?.actorId ?? null),
    source: init.source ?? parent?.source ?? "USER",
    depth: init.depth ?? parent?.depth ?? 0,
    causationId: init.causationId !== undefined ? init.causationId : (parent?.causationId ?? null),
  };
  return store.run(next, work);
}

/** Called by `requireUser`: the first person identified in this context is the actor. A no-op outside one. */
export function noteActor(userId: string): void {
  const current = store.getStore();
  if (current && current.actorId === null) current.actorId = userId;
}

/** For work caused by an event (an automation or agent step): one hop deeper, tracing back to that event. */
export function causedBy(
  event: { id: string; correlationId: string; depth: number },
  source: string,
  actorId: string | null = null,
): Partial<EventContext> {
  return {
    correlationId: event.correlationId,
    causationId: event.id,
    depth: event.depth + 1,
    source,
    actorId,
  };
}
