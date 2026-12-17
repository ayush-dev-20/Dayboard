# 0022. AI agent runtime: a registry of declared tools, staged changes, approval bound to the exact input

**Status:** Accepted
**Date:** 2026-12-17
**Phase:** V3

## Context

V3 feature 09 lets a person state a goal and have the app work through it in several steps. The V2 assistant already has read tools and a proposal card, but it answers in one chat turn and has no record of what it did. The risks are an agent that changes things nobody approved, instructions hidden in a note taking effect, work that is lost or done twice when a server dies, and private text spreading into logs.

## Decision

- **One registry of declared tools** (`src/modules/agents/tools/registry.ts`). Every tool has a name, a Zod input schema, a scope, a risk class (`READ_ONLY`, `LOCAL_REVERSIBLE`, `LOCAL_DESTRUCTIVE`), an approval policy, an audit event, a `summarize` that returns counts and refs only, and an owner-scoped `execute`. A unit test fails if a field is missing, if a read-only tool imports a mutation, or if an approval policy is weaker than its risk allows. There is no delete, sharing, automation or outside-request tool, and no database access: the registry is the whole of what an agent can do.
- **The model only stages.** A `stage*` tool validates its input (Zod, ownership, and access for comments) and adds an operation to the run's plan. Nothing is written. The plan is a list of operations, each with the validated input and a SHA-256 `input_hash`; the approval holds the hash of the whole list.
- **Approval is bound to the exact input.** `approval_requests` (feature 08) gets one row per plan (`requester_type = AGENT`, `step_ref` = plan id). Applying recomputes every hash and refuses unless an `APPROVED`, unexpired request of the same person matches. Editing rows creates a new hash on a still-pending request; a changed plan after approval no longer matches. The model has no tool, parameter or text that approves anything.
- **Bulk is destructive.** A plan that touches 10 or more items, or sets one field on many, is classed `LOCAL_DESTRUCTIVE` whatever its tools say, so it always needs the explicit button, pressed after Review.
- **Applying goes through the UI's own mutations** inside `withEventContext({ source: "AGENT:{runId}", actorId: null, depth: 1 })`, one `agent_effects` row per operation (`{approvalId}:{operationId}`) written in the same transaction as what it creates, and one `audit_log` row per approval (counts and kinds, `proposal_id` = the approval id, unique). A second apply finds the effects and the audit row and does nothing.
- **The loop runs as a job, and starts at once.** `agent.run` is an ordinary job handler (safe to run twice, 12 tool steps, 3 minutes, 30,000 characters of retrieved text). On a host with a worker the worker runs it; the start route also runs it straight away with `after()`, because the only job caller in production is a cron that fires every few hours. A retried run **re-plans from the goal** (planning only reads and stages), while **applying** resumes through the effects keys. Each step row is written before the next begins, and the worker checks for cancel between steps.
- **Reuse the V2 provider path.** The loop is `runAssistantTurn` with the registry's tools and the prompt `AGENT_V1`; one `AGENT_RUN` usage row per run. Retrieved note, task and calendar text is untrusted data in `<data>` blocks; scope, risk and approval never depend on what the model says.
- **Privacy.** `agent_steps.summary` holds counts, kinds and item refs from an allow-list, never titles or text. The goal and the final answer live only in the person's own run record, kept 90 days.
- **Limits.** Per run as above; per person 10 runs a day and 3 at once (`AGENT_DAILY_LIMIT`); plans of at most 50 operations; five scope items.

## Alternatives considered

- **Move the V2 tools into the new registry:** the cleaner end state, but it changes the assistant route, its mock script and its tests for no gain to the person. Wrapping keeps the assistant byte-for-byte.
- **Let the model call write tools with an approval flag:** an approval flag is data the model can fill in. A separate table the model cannot reach, checked by hash, cannot be faked by text.
- **Worker only:** the specified design, and right on a worker host, but on the current host a goal would sit in the queue for hours.
- **Resume the model mid-conversation:** needs the transcript stored (private text) and gives nothing, since planning has no side effects.
- **One approval per risk class:** more cards for the same decision; the plan's riskiest operation sets the class instead.

## Consequences

- A new tool is one file plus a registry entry and its tests. The registry test blocks a tool without a risk class or with a weaker approval than its risk.
- The apply path is the only code that writes on an agent's behalf, so it is the one place to review.
- Runs on the current host start immediately but are bounded by the route's time limit; a run that dies is retried by the next tick.
- Reading shared items is not part of this feature: the agent is owner-scoped for reads (narrower than the spec).
