# 0020. Domain events: the event log is the outbox, deliveries fan out to consumers

**Status:** Accepted
**Date:** 2026-12-17
**Phase:** V3

## Context

V3 feature 08 (automations) and later consumers need to react to "a task was completed" or "a note was created" without the mutation code knowing about them. A reaction must happen if and only if the change committed, must survive a crash, and must never block or break the request that caused it. The app is a modular monolith on Postgres, with a job queue and a worker (ADR 0009) that also runs as a tick on Vercel.

## Decision

- **The event row is the outbox record.** `domain_events` is append-only and is written with `emit(tx, …)` **inside the transaction of the change**. There is no separate outbox table. `emit` takes a transaction handle (a type error with the bare client), validates against a **closed catalogue** (one strict Zod schema per type, unknown keys refused), and stamps correlation id, actor, source and depth from an ambient context (`AsyncLocalStorage`).
- **Payloads hold ids and small facts, never content** (titles, text, comment bodies, file names). A consumer loads what it needs by id through the access check when it runs, so a revoked person gets nothing from an old event.
- **Deliveries.** `event_deliveries` has one row per `(event, consumer)`; the primary key is the idempotency guarantee. A dispatcher reads new events and inserts a `PENDING` delivery per subscribed consumer (`ON CONFLICT DO NOTHING`). A deliverer claims due deliveries with `FOR UPDATE SKIP LOCKED` and runs the handler. Delivery is **at least once**; handlers are idempotent (they receive `event.id:consumer` as an idempotency key). Failures retry at 1 min, 5 min, 30 min, 2 h, 6 h, then `DEAD`; a permanent error goes straight to `DEAD`. One consumer failing never affects another or the request.
- **Order.** Deliveries for one consumer and one entity run in `seq` order: event N+1 waits while N is pending, running or retrying. There is no order across entities.
- **Commit-order safety.** A `bigserial` is taken at insert time, but transactions commit in another order, so a cursor on `seq` alone could skip an event that commits late. Each event also records `tx_id` (`pg_current_xact_id()`); the dispatcher reads only events whose `tx_id` is below the oldest running transaction (`pg_snapshot_xmin`), ordered by `(tx_id, seq)`, and keeps its cursor on that pair in one locked row, so two dispatchers cannot both fan out.
- **Append-only is enforced in the database.** A trigger rejects `UPDATE` and `DELETE`, except: setting `actor_id` to `NULL` (a foreign-key `ON DELETE SET NULL` when an account is deleted), a delete made by a foreign-key cascade (an account's own events), and a delete inside `prune_domain_events()`, which raises a session flag.
- **Loop guard.** `depth` is 0 for a person's action and +1 per automation or agent hop. `emit` refuses an event deeper than 3 (logs a counted warning, writes nothing, does not fail the change).
- **Coalescing.** `note.updated` is emitted at most once per note per 5 minutes, decided in the saving transaction from the note's latest event.
- **Retention.** Daily prune: events older than 90 days (and their deliveries), finished deliveries older than 30 days, dead ones after 30 days.
- **No polling of an idle database.** Dispatch and delivery run in one job, `events.process`, on a 15 second schedule. A worker host gets events within seconds; Vercel gets them at the next tick (the schedule skips missed slots, it never replays them).

## Alternatives considered

- **A separate outbox table plus the event log:** two writes and two retention rules for one fact. Rejected: the event is the record.
- **Cursor on `seq` only:** simple, and loses events under concurrent commits. Rejected for the `tx_id` pair.
- **`LISTEN/NOTIFY` or an external bus (Kafka, SQS):** more moving parts than a monolith with a job queue needs, and not available on the serverless host. Out of scope.
- **Event sourcing:** rows stay the source of truth; events only announce change.
- **Enqueueing a job in every emitting transaction:** every mutation would contend on one `dedupe_key`. Rejected for the schedule.

## Consequences

- Every write path that should be visible to automations emits an event inside its own transaction; a registry test (`MUTATION_EVENTS`) proves each does, and that a rollback removes the event.
- Production has no consumer until feature 08, so events are written and pruned but not delivered. The cost is one small insert per listed mutation.
- A long-running open transaction anywhere in the cluster holds dispatch back until it ends. Dispatch lag is a metric (feature 13).
- The `tx_id` column and the cursor use Postgres `xid8` (13+).
