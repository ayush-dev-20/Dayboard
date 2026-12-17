# 0021. Automation engine: a fixed registry, runs with idempotent effects, approvals as a table

**Status:** Accepted
**Date:** 2026-12-17
**Phase:** V3

## Context

V3 feature 08 lets a person define WHEN / IF / THEN workflows that act on their own data. Feature 07 gives it domain events and consumers; the job queue gives it a worker. The risks are runaway loops, double effects when an event or a job is delivered twice, and an action that changes more than the person agreed to.

## Decision

- **A fixed registry, not a language.** Triggers, conditions and actions live in one registry (`src/modules/automations/registry.ts`). Each entry has a Zod config schema, `describe` (the preview sentence), `plan` (a dry run that changes nothing) and, for actions, `execute` and a risk class. A definition is stored as validated JSON and re-validated on every load. Nothing free-form reaches a mutation. First release: 5 triggers, 5 conditions, 6 actions, no branching, no formulas, nothing destructive or external.
- **Matching is a consumer.** `automation.match` (feature 07) subscribes to `task.created`, `task.completed` and `note.created`, finds the owner's enabled automations and inserts one run per `(automation, event)` (a unique index), then queues the job `automation.run`. The run **snapshots the definition** so an edit cannot change a queued run.
- **Conditions read fresh data by id** with the owner's scope; events carry no titles. An item that is gone skips the run.
- **One effect, once.** Every action that creates something writes a row in `automation_effects` (`{runId}:{step}:{n}`, unique) **in the same transaction** as the thing it creates, and checks the key first. A retry of a half-done step finds the effect and does not create it again. Steps are recorded one by one; a retry resumes at the first unfinished step; steps already done are never rolled back.
- **Actions are the UI's own mutations**, called with the owner's id inside `withEventContext(causedBy(event, "AUTOMATION:{id}"))`, so what they create carries the automation as `source`, the causing event and `depth + 1`. Feature 07's loop guard (depth over 3) and the matcher's "never react to my own events" stop loops. Project, tag and template ids are re-checked at run time.
- **Approvals are a table** (`approval_requests`), shared with the agent runtime (feature 09). A step marked "Ask me first" creates a request holding a hash of the exact validated action input and pauses the run. The executor refuses a step unless an `APPROVED` request exists for the same run, step and hash, so a changed input needs a new approval. Requests expire after 7 days.
- **Safety.** Per automation: 60 runs an hour and 500 a day (over the cap it is disabled and the owner told); five failures in a row disable it. Editing an enabled automation turns it off until its new version has been previewed (`previewed_version`). Run results, steps, audit rows and notifications hold ids, counts and kinds, never titles or text.
- **Schedules** are a column (`next_run_at`) read by a one-minute scan job: one indexed query, one run per window (`schedule_window` unique), a window more than an hour late is `SKIPPED`.

## Alternatives considered

- **A visual canvas or a scripting language:** more power than the first release needs and far harder to preview, test and keep safe. Rejected (`../Agent.md` §7).
- **Run the actions inside the consumer:** an action can be slow or fail; delivery retries would then repeat earlier steps. Rejected for a run with recorded steps.
- **Rely on event ids alone for idempotency:** protects against a repeated event, not against a crash between "created the note" and "marked the step done". The effects table does.
- **Approval as a flag on the run:** cannot bind the approval to the exact input, and the agent runtime needs the same thing.

## Consequences

- A new trigger, condition or action is a registry entry with its tests; a test fails if one lacks `describe`, `plan` or a risk class.
- Production runs events and schedules only as often as the job tick fires (see `background-worker-and-jobs_v2.md`); a worker host or a real cron removes the delay.
- Feature 09 uses `approval_requests` with `requester_type = AGENT` and the same executor guard.
