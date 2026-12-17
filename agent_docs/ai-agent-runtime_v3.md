# Feature: AI agent runtime and MCP server

**Phase:** V3 (feature 09)
**Status:** Done for slices A to D except the two checks that need things this environment does not have: a run against a real model, and a real Claude Code / Gemini CLI connection (see "What was deferred"). Migrations `0032` and `0033` are applied to dev and test only, **not production**.
**Date:** 2026-12-17

## What was built

- **A run** (`src/modules/agents/`): a person gives a goal (optionally pointed at up to 5 items) on `/assistant?mode=run` ("Do this for me"). The job `agent.run` works through the V2 assistant's tool loop with a registry of tools. Read tools run; **stage tools only record a request**. Every step is a row (`agent_steps`: kind, tool, status, counts, never text), so the timeline shows live progress and survives a restart. A run ends in an answer, or in a **plan** waiting for approval.
- **The registry** (`tools/`): `searchWorkspace`, `getItem`, `listTasks`, `findRelated`, `listJournalEntries`, `getCalendar` (read) and `stageCreateNote`, `stageCreateTasks`, `stageUpdateTasks`, `stageLinkNoteToTask`, `stageArchiveItems`, `stageCreateComment` (stage). Each declares scope, risk, approval policy and audit event; `declarationProblems` (integration test `agents-registry`) fails on a missing field or a policy weaker than its risk allows. No delete, share, automation, send or database tool exists.
- **Plans and approval** (`operations.ts`, `plan.ts`, `apply.ts`, `approvals.ts`): a plan is a list of atomic operations, each with a SHA-256 of `{tool,input}`; the approval row (`approval_requests`, `requester_type AGENT`, `step_ref` = plan id) stores the hash of the whole list. Applying checks the approval is `APPROVED`, unexpired and still matches the hash, takes a 120 s lease, writes the audit row (counts only, `proposal_id` = approval id, unique), runs the operations through the normal mutations inside `withEventContext` (source `AGENT:{runId}`, depth 1), and records each in `agent_effects` (`{approvalId}:{opId}`) in the same transaction, so a crash and retry does nothing twice. A person can untick rows or edit a title or date before approving; that rewrites the hash. Ten or more operations is `LOCAL_DESTRUCTIVE` and cannot be approved without opening Review.
- **Auto-apply** is off by default (`agentAutoReversible`). When on, only a plan of fewer than 10 reversible operations applies without asking; the decision is made from the setting and the count, never from model text.
- **MCP** (`mcp/`, `src/app/api/mcp/route.ts`): a hand-written, stateless JSON-RPC endpoint (`initialize`, `ping`, `tools/list`, `tools/call`; no SDK, ADR 0025). Bearer token only, no cookies. Tokens (`dbk_` + 256 random bits) are stored as SHA-256, shown once, scoped (`tasks:read`, `notes:read`, `tasks:stage`, `notes:stage`, `comments:stage`; `journal:read`, `calendar:read` are off by default), expire (default 90 days, max 365), at most 5 live, revocable. **A stage call over MCP always creates a pending approval; it never auto-applies**, whatever the setting. Calls are recorded as a burst `agent_runs` row per token (origin `MCP`, client name from `initialize`, fixed goal text) with step rows; rate limited (60/min, 2000/day per token, 20 pending MCP plans). Apply writes audit source `MCP`. A missing, wrong, expired, revoked token, or MCP off for the person, is a bare 401 (404 if `MCP_ENABLED` is off).
- **UI**: Assistant page tabs Chat | Do this for me (goal form, scope chips, runs list, timeline with Stop, answer with sources, approval card); the Approvals tab on `/automations` shows agent plans as the same card; the bell has `AGENT_APPROVAL` and `AGENT_FAILED`; command menu "Do this for me…"; Settings → AI has "Allow agent runs" and "Make small reversible changes without asking"; Settings → Connections (only when `MCP_ENABLED`) has the on/off switch, token list, Make token, and setup lines. Turning MCP off revokes every token.
- **Stdio bridge**: `pnpm mcp` (`scripts/mcp-stdio.mjs`) forwards line-delimited JSON-RPC to the HTTP endpoint with `DAYBOARD_URL` and `DAYBOARD_TOKEN`.
- **Env**: `AGENT_ENABLED`, `AGENT_DAILY_LIMIT` (10), `AGENT_MAX_STEPS` (12), `AGENT_RUN_TIMEOUT_SECONDS` (180), `MCP_ENABLED` (false), `MCP_RATE_PER_MINUTE` (60), `MCP_DAILY_LIMIT` (2000). Both Playwright web servers set `MCP_ENABLED=true`; so does the integration config.
- **Tests**: unit `agents` (hashes, risk, summary allow-list, prompt); integration `agents` (34: staging writes nothing, apply once, approval bypass cases, crash recovery, limits, scope, injection), `agents-registry`, `mcp` (7: 401s, scope filtering, stage and approve once, other people's items, off/revoke, hashing, token cap); `e2e/agent.spec.ts` (run and approve, reject, axe light and dark, MCP flow end to end).

## Why

The assistant could answer questions but not do multi-step work. The runtime lets a person state a goal and review exactly what would change, with the model unable to apply anything itself. The same staged-and-approved path serves outside AI tools, so a token gives no more power than a person clicking Approve. See ADR 0022 and ADR 0025, and the spec's §0 and §11 for what differs from the written spec.

## What was deferred

- **A run against a real model** and **a real Claude Code / Gemini CLI connection** were not possible here. Everything ran against the mock provider and a scripted JSON-RPC client. The setup lines in Settings → Connections say they are unverified. Do both once and record the working lines.
- **D3, OAuth for MCP**: Better Auth 1.7.7 bundles no MCP or OAuth-provider plugin. Tokens only.
- **`getMemories`**: feature 10 is not built. Add it as one more entry in `READ_TOOLS`.
- **Reads are owner-only** (narrower than the spec's shared-aware reads); only comments use `requireAccess`.
- **MCP plans never auto-apply** (stricter than spec §7A).
- A retried run **plans again from the goal** (it only reads and stages, so nothing doubles); applying is what resumes.
- **One `APPLY` step per apply attempt**, not per operation; **one `AGENT_RUN` usage row per run**.
- Hosts without a worker: Vercel's GitHub cron ticks every 2 to 5 hours. The start route also runs the job straight away with `after()`, which covers a normal start, but retries and apply-after-approval wait for a tick. A worker host fixes it.

## Related files

- `src/modules/agents/runner.ts`: the loop; `plan.ts`, `apply.ts`: plan and hash-checked apply; `approvals.ts`: decision hook and expiry.
- `src/modules/agents/tools/registry.ts`: the whole of what an agent can do; `read.ts` must import no mutation.
- `src/modules/agents/mcp/{tokens,server}.ts`, `src/app/api/mcp/route.ts`: tokens and the endpoint.
- `src/db/schema/agents.ts`, migrations `0032_agent_runtime.sql`, `0033_agent_plan_lease.sql`.
- `src/components/agents/`, `src/components/settings/connections-settings.tsx`.

## Hand-off notes

- **Production:** run `0032` and `0033` only when asked (`scripts/migrate.ts`). `0032` also seeds the `agent.prune` schedule.
- `decideApproval` (feature 08) calls `onAgentDecision` for `requesterType AGENT`; `expireApprovals` also expires agent plans. Keep both when changing approvals.
- `audit_log.source` now allows `AGENT` and `MCP`; step summaries go through `sanitizeSummary` (an allow-list), so new summary fields must be added there.
- `agent_runs.goal` is private text and has a 1 to 1000 character check; MCP burst rows carry a fixed line instead.
- Related: `automation-engine_v3.md` (approvals, jobs), `domain-events-and-outbox_v3.md` (event source), `ai-assistant_v1.md` / the V2 assistant docs (tool loop).
