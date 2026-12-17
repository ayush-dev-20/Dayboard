# Feature: Automation engine

**Phase:** V3 (feature 08)
**Status:** Done for slices A, B and C. A person builds a WHEN / IF / THEN automation in the browser, reads its sentence, tests it, turns it on, and it runs through events and the worker, with approvals, schedules, a manual trigger, rate caps and auto-disable.
**Date:** 2026-12-17

## What was built

- **Tables** (migration `0031`, expand-only): `automations`, `automation_runs`, `automation_run_steps`, `automation_effects`, `approval_requests`. The same migration widens two checks (`audit_log.source` gets `AUTOMATION`, `notifications.kind` gets `AUTOMATION_NOTIFY`, `AUTOMATION_APPROVAL`, `AUTOMATION_DISABLED`) and adds the `automation.scan` schedule (every 60 s).
- **The registry** (`src/modules/automations/definitions.ts`, pure, also used by the browser): 5 triggers (task completed, task created, note created, schedule, manual), 5 conditions (project is / is not, tag, priority, title contains, due within N days), 6 actions (create note, create task, add tag, move to project, set due date, notify), each with a Zod config, a `describe` sentence and (actions) a risk class. `normalizeDefinition` is the only way a definition enters or leaves the database, so every load is validated again.
- **Matching** (`match.ts`): the consumer `automation.match` (feature 07) turns `task.created`, `task.completed` and `note.created` into one run per `(automation, event)` and queues `automation.run`. It skips an event the automation itself caused (`source = AUTOMATION:{id}`), and records a `SKIPPED / DEPTH_LIMIT` run instead of acting when the chain is too long.
- **Running** (`runner.ts`): works from the run's own snapshot of the definition; writes step rows one by one and resumes at the first unfinished step; wraps every action in `withEventContext` so what it creates carries `source = AUTOMATION:{id}`, the causing event, and depth + 1; announces `automation.triggered` once at the first claim. Conditions read fresh data by id (`data.ts`).
- **Actions** (`actions.ts`): `prepare` works out the exact values and checks that everything named still exists and is the owner's (no writes), `planAction` is the dry run, `executeAction` does it. Things an action _creates_ (note, task, notification) record a row in `automation_effects` in the same transaction as the thing, under `{runId}:{step}:{n}`, so a retry creates nothing twice. Tag, move and due-date are idempotent by nature.
- **Approvals**: a step marked _Ask me first_ creates an `approval_requests` row holding a SHA-256 of the action, its settings and the item (`hash.ts`), pauses the run, and tells the owner in the bell. The step runs only when an `APPROVED` row exists for the same run, step and hash; approving queues the run again; rejecting or a 7-day expiry (swept by `automation.scan`) cancels the rest. Answering is owner-only and once.
- **Schedules and manual** (`scan.ts`, `schedule.ts`): `automations.next_run_at` is read by one indexed query every minute; each due automation is taken with `FOR UPDATE SKIP LOCKED` and its run keyed by the local window (`2026-03-30T09:00`), so two workers make one run. A window more than an hour late is `SKIPPED / MISSED_WINDOW`. A manual automation runs from **Run now** in the builder.
- **Limits** (`limits.ts`): a run that passed its conditions counts toward 60 an hour and 500 a day; over that it is cancelled, the automation is turned off (`RATE_CAP`) and the owner is told. Five failed runs in a row turn it off (`REPEATED_FAILURE`). At most 20 live automations per person. Editing what an automation does turns it off until its new version has been previewed (`previewed_version = version`); a rename changes nothing else.
- **Service and actions** (`service.ts`, `src/actions/automations.ts`, `src/lib/validations/automations.ts`): create, update, duplicate, delete / restore (soft), preview, test (dry run on a chosen item), enable / disable, run now, retry (resumes at the first unfinished step; picks up an edit only when the steps already done are unchanged), cancel, decide approval. Reads in `queries.ts`.
- **UI**: sidebar group **Automate** with `/automations` (also under More on a phone). Three tabs as plain links: **Automations** (hairline list, sentence, On/Off switch and word, last run), **Activity** (runs with status text and icon, filter, expandable steps, Retry / Cancel), **Approvals** (a card per request: Review, Approve, Reject). `/automations/[id]` is the builder: WHEN / IF / THEN form rows, up / down buttons (no drag), a live-region sentence, Test, Turn on, Delete, and the automation's own run history. The bell lists the three new notification kinds.
- **Small additions elsewhere**: `addTagToItem` in `src/db/mutations/tags.ts` (add one tag, keep the rest); `ensureAutomationHandlers()` in `src/lib/jobs/builtin.ts`.
- **Tests**: unit `automations-pure` (26: schemas, sentences, placeholders, conditions, schedule windows with daylight saving, caps, approval fingerprint); integration `automations` (27: once per event, effects once under a crash and resume, each condition, item deleted, loops and depth 3, edit turns it off, authorization, project deleted then Retry, approvals including a mismatched hash and a stranger, schedule with two workers and a missed window, manual, caps, five failures, privacy); `e2e/automations.spec.ts` (build, test, turn on, run once; skipped run; Ask me first; failure and Retry; off runs nothing; list; axe light and dark; 360 px).

## Why

People repeat small chains ("when this is done, make that"). The engine does them with a short list of clearly described pieces, shows a plain sentence and a dry run first, and keeps every effect once, owner-scoped, logged and stoppable. See ADR 0021 and the spec's §0 table for what changed from the written spec.

## What was deferred

- **Run from the command menu** (feature 11 does not exist yet). Run now is in the builder.
- **Notes as the item of a manual run** (the builder offers recent tasks); the server accepts a note.
- **Hosts without a worker**: on Vercel the GitHub cron ticks every 2 to 5 hours (`background-worker-and-jobs_v2.md`), so event-triggered automations are delayed by that, and most **scheduled** ones are skipped as `MISSED_WINDOW` (a window more than an hour late is never replayed). A worker host, or a real cron calling `/api/jobs/tick` every minute, fixes both. The run history says why a run was skipped.
- **Migration `0031` is applied to dev and test only.** Production waits for the user's word.
- Destructive actions, email, webhooks, branching, several triggers, AI steps, sharing automations: out of scope (spec §10).

## Gotchas

- **Add a trigger, condition or action in `definitions.ts` and in `actions.ts` / `conditions.ts` together.** The unit test checks labels and risk classes; the `switch`es are exhaustive, so TypeScript fails until you do.
- **Runs hold no titles.** Step results, summaries, audit rows and notifications hold ids, counts and fixed words. Approval cards (`approval_requests.items`) and the Test report do show titles, to the owner only.
- **`automation.match` creates a run for every matching event, even if the conditions then fail** (a `SKIPPED` run says why, as the spec asks). Only runs that pass their conditions count toward the rate cap.
- **A run's definition is a snapshot.** Editing an automation does not change a queued run; Retry re-snapshots only when nothing done would change.
- **Do not widen `automation_runs` uniqueness lightly**: `(automation_id, event_id)` and `(automation_id, schedule_window)` are what make "once per event / window" true across workers.
- E2E drives the worker with `makeAutomationSchedulesDue()` then `POST /api/jobs/tick` (twice: an event, then the run it queued).
- The builder's bottom bar uses `fixed` positioning with a left offset for the sidebar; if the shell's width changes, check it.

## Related files

- `src/db/schema/automations.ts`, `drizzle/migrations/0031_automation_engine.sql`, `docs/decisions/0021-automation-engine.md`.
- `src/modules/automations/`: `definitions`, `placeholders`, `conditions`, `schedule`, `messages`, `hash`, `data`, `actions`, `runner`, `match`, `scan`, `limits`, `handlers`, `service`, `queries`.
- `src/actions/automations.ts`, `src/lib/validations/automations.ts`, `src/modules/comments/notifications.ts` (list for the new kinds), `src/components/notifications/notification-bell.tsx`.
- `src/app/(app)/automations/page.tsx`, `src/app/(app)/automations/[id]/page.tsx`, `src/components/automations/*`, `src/components/layout/nav-items.ts`.
- `tests/unit/automations-pure.test.ts`, `tests/integration/automations.test.ts`, `e2e/automations.spec.ts`, `e2e/db.ts`.
- Related: `domain-events-and-outbox_v3.md`, `background-worker-and-jobs_v2.md`, `comments-and-mentions_v3.md`, `templates_v3.md`.
