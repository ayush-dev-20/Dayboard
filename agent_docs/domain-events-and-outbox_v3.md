# Feature: Domain events and outbox

**Phase:** V3 (feature 07)
**Status:** Done for slices A, B and C. Events are written inside the real mutations, fanned out to consumers with retries, dead letters and per-entity order, with a loop guard, retention and an operator status script. **No consumer ships yet** (feature 08 is the first), so in production events are written and pruned, not delivered.
**Date:** 2026-12-17

## What was built

- **Tables** (migration `0030`): `domain_events` (append-only; `seq`, `id`, `type`, `schema_version`, owner, actor, `source`, entity, `payload`, `correlation_id`, `causation_id`, `depth`, and `tx_id`), `event_deliveries` (one row per event and consumer, primary key is the idempotency guarantee), `event_cursors` (the dispatcher's place). The same migration adds the append-only trigger, `prune_domain_events(days)`, and the two schedules.
- **Catalogue** (`src/modules/events/catalogue.ts`): 14 event types, each a strict Zod schema built only from ids, dates, times and fixed word sets (a test feeds a title into every text field and expects refusal). `emit` refuses an unknown type, an extra key, and an entity that does not match the type.
- **`emit(tx, event)`** (`emit.ts`): takes a transaction (the bare client is a type error, checked in the tests), stamps correlation id, actor, source and depth from the ambient context, coalesces `note.updated` (one per note per 5 minutes, from the note's latest event), and refuses depth over 3 (a counted warning, nothing written, the change is not failed).
- **Context** (`context.ts`, `AsyncLocalStorage`): `runAction` opens it for every Server Action (correlation id from `x-request-id`, source `USER`), `requireUser()` fills in the actor, the job runner opens one per job (source `SYSTEM`, job correlation id), the sync push opens one with source `SYNC`. Outside all of these an event is `SYSTEM` with no actor.
- **Emitting mutations** (registry `MUTATION_EVENTS` in `mutation-events.ts`, proven by `tests/integration/events.test.ts`, 25 rows including the "no change, no event" ones): `createTask`, `createTasksBatch`, `completeTask` (also the next occurrence and subtask copies), `undoCompleteTask`, `setTaskStatus`, `uncompleteTask`, `updateTask` (due date only), `setTodoComplete`, `createNote`, `saveNoteContent`, `saveNoteTitle`, `projectNoteFromLive`, `createSubNote`, `createNoteFromTemplate`, `createJournalEntry`, `createProject`, `acceptInvitation` (project), comment create and reply, `connectAccount` (calendar).
- **Dispatch and delivery** (`dispatch.ts`, `deliver.ts`, `consumers.ts`, `retry.ts`, `handlers.ts`): job `events.process` every 15 s fans out then delivers. `registerConsumer({ name, types, handle, maxAttempts })`; handlers get `{ event, idempotencyKey, attempt, log, requireAccess }`. Failures retry at 1 min, 5 min, 30 min, 2 h, 6 h; `PermanentError` is dead at once; `SkipDelivery` marks `SKIPPED`; any other error is stored as `UNEXPECTED` (never its text). A claim is leased for 5 minutes, so a crashed worker's delivery is taken over. Work a consumer does is traced back: its events carry the correlation id, `causation_id` = the event, `depth + 1`, source `CONSUMER:<name>`.
- **Retention and operations**: job `events.prune` daily 03:30 UTC (events 90 days, finished deliveries 30, dead 30); `pnpm events:status`; `pnpm events:retry <event> <consumer>` (puts a dead delivery back, writes no event).
- **Env**: `EVENT_RETENTION_DAYS` (90), `EVENT_MAX_ATTEMPTS` (5).
- **Tests**: unit `events-pure` (14); integration `events` (52); `e2e/events.spec.ts` (complete in the UI, undo, complete again: one event each, by the clicker, no title in any event).

## Why

Automations (feature 08) and later consumers must react to changes without the mutations knowing them, exactly when a change commits, and without ever slowing or breaking the request. The event row doubles as the outbox record, so there is one write and one retention rule. See ADR 0020.

## What was deferred

- **No built-in consumer.** The registry and `events.process` are ready; feature 08 registers `automation.match`. Nothing in production consumes events today.
- **"Kick at the end of a request"** through the tick endpoint on serverless hosts: not built. On Vercel the delivery waits for the next tick (and the GitHub cron fires every 2 to 5 hours, see `background-worker-and-jobs_v2.md`). On a worker host it is seconds.
- **Metrics** (events per type, dispatch lag over time, delivery latency): `eventStatus()` and `loopGuardHits()` expose the numbers; feature 13's admin page is the place that shows them. Counters are per process.
- `EVENT_DISPATCH_INTERVAL_SECONDS` is not an env variable: the cadence lives in `job_schedules` (`events.process`, `every 15s`).
- Events for permanent deletes, Trash, tags, views and the other tables: not in the catalogue.
- **Migration `0030`** is applied to dev, test and production (production on 2026-12-17, at the user's request). The app code is not deployed until it is committed and pushed.

## Gotchas

- **Add an emit inside the transaction, never after it.** A mutation that opens no transaction (`createProject` used to take a bare client; `saveNoteTitle` did) must be given one first. `emit` will not compile with `db`.
- **`tx_id` holds dispatch back.** The dispatcher reads only events older than every running transaction in the cluster, so a long idle-in-transaction connection delays delivery until it ends. `pnpm events:status` shows the backlog.
- **A DONE delivery keeps a future `next_attempt_at`** (the claim lease). It is never read again; to re-run one by hand set it to the past too (or use `events:retry` for a dead one).
- **Append-only has three doors**: `actor_id` set to NULL (account deletion), a foreign-key cascade (an account's own events), and `prune_domain_events`. Anything else raises.
- **`task.completed` also writes `task.status_changed`**, and a recurring completion writes `task.created` for the next occurrence and for its subtask copies. A journal entry writes `journal.entry_created` only, not `note.created`. These are choices (spec §0): change them in `mutation-events.ts` and the code together.
- `project.shared` carries `granteeId` (the spec lists only `role`), and is written when an invitation is accepted, not when it is sent.
- `automation.triggered` is in the catalogue and emitted by nothing yet: a dormant seam for feature 08. Do not remove it.

## Related files

- `src/db/schema/events.ts`, `drizzle/migrations/0030_domain_events_and_outbox.sql`, `docs/decisions/0020-domain-events-and-outbox.md`.
- `src/modules/events/`: `catalogue`, `context`, `emit`, `consumers`, `dispatch`, `deliver`, `retry`, `prune`, `status`, `handlers`, `mutation-events`.
- Emit sites: `src/db/mutations/{tasks,todos,notes,note-tree,templates,journal,projects}.ts`, `src/modules/sharing/service.ts`, `src/modules/comments/service.ts`, `src/lib/calendar/store.ts`.
- Context entry points: `src/lib/actions.ts` (`runAction`), `src/lib/session.ts` (`requireUser`), `src/lib/jobs/runner.ts`, `src/lib/sync/push.ts`; jobs registered in `src/lib/jobs/builtin.ts`.
- `scripts/events-status.ts`, `scripts/events-retry.ts`; `tests/unit/events-pure.test.ts`, `tests/integration/events.test.ts`, `e2e/events.spec.ts`; `tests/integration/setup.ts` (the mocked `requireUser` calls `noteActor`).
- Related: `background-worker-and-jobs_v2.md`, `sync-engine_v2.md`, `permissions-and-sharing_v3.md`, `comments-and-mentions_v3.md`.
