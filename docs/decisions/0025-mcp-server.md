# 0025. MCP server: a hand-written stateless endpoint over the same registry, with personal tokens

**Status:** Accepted
**Date:** 2026-12-17
**Phase:** V3

## Context

Feature 09 slice D lets a person's own AI tool (Claude Code, the Gemini CLI, any MCP client) work in their Dayboard. The external tool runs the model; Dayboard only answers tool calls. The data leaves Dayboard to a service Dayboard does not control, so the channel must be opt-in, narrow and unable to write on its own.

## Decision

- **A hand-written JSON-RPC layer, no SDK.** One stateless Route Handler `POST /api/mcp` answers `initialize`, `notifications/initialized`, `ping`, `tools/list` and `tools/call` (tools only, no resources or prompts) in MCP's streamable HTTP form, replying with plain JSON. `@modelcontextprotocol/sdk` is not installed; the surface needed is three methods, every call is an ordinary request, and nothing then depends on the SDK's transport rules or its version. The tests speak the protocol with a small client of their own.
- **Tool definitions are generated from the registry** (`src/modules/agents/mcp/`): names, descriptions and JSON Schemas come from each tool's Zod schema, filtered by the token's scopes and by availability. A test compares the two. The MCP-only read tool `getRunStatus({ planId })` lets the external tool learn whether a staged plan was approved and applied.
- **A stage tool creates a plan and its approval at once** and returns `{ planId, approvalId, status: "WAITING_APPROVAL", summary }`. The channel has no way to approve, edit or apply. **An MCP plan never applies on its own,** even when the person turned on "make reversible changes without asking": that setting is for in-app runs. (A stricter reading than the spec's §7A; vetoable.)
- **Personal access tokens** (`mcp_tokens`): a 256-bit random secret shown once, stored as SHA-256, compared in constant time on every request; scopes (`tasks:read`, `notes:read`, `tasks:stage`, `notes:stage`, and the off-by-default `journal:read`, `calendar:read`); default expiry 90 days, at most one year; at most 5 live tokens; revoke works on the next call; disabling MCP or deleting the account revokes all. A missing, wrong, expired or revoked token answers 401 with no detail. 60 calls a minute and 2,000 a day per token; a response is capped at 30,000 characters with a plain "truncated" note.
- **A run per burst.** Calls from one token share one `agent_runs` row (`origin = 'MCP'`, new after 30 minutes quiet); each call is an `agent_steps` row (counts and refs only), so the timeline, approvals and audit trail are the existing ones, labelled "From {client} · {token name}". Token creation, first use and revocation write `audit_log` rows with `source = 'MCP'`.
- **Stdio launcher** (`pnpm mcp`, bundled to `dist/mcp.mjs` like the worker): reads JSON-RPC lines from stdin, forwards each to the endpoint with the token from the environment, writes the answers to stdout. It carries no logic of its own.
- **D3 (OAuth sign-in) is deferred.** Better Auth 1.7.7, as installed, bundles no MCP or OAuth-provider plugin; writing an authorization server is a security surface that tokens avoid. Tokens suit a person's own tools; a hosted connector is a later decision with its own ADR.

## Alternatives considered

- **The official SDK:** well tested and the standard client for tests, but a new dependency for three methods and a transport written for long-lived servers. Rejected for now; easy to adopt later because the tool list is generated.
- **Sessions (`Mcp-Session-Id`):** not needed for a stateless tools-only server and awkward on serverless.
- **Letting a token auto-apply small reversible plans:** convenient, but the person's own prompt-injected external model could then write without anyone looking. Rejected.
- **Our own OAuth server now:** large, easy to get wrong, and not needed for a person's own tools.

## Consequences

- Anything new an agent can do becomes available over MCP only through the registry, so the approval rules cannot be skipped by this door.
- The endpoint is a second way in to personal data, so it is off by default per person and per deployment (`MCP_ENABLED`), and every call is limited and logged without content.
- The exact setup lines for Claude Code and the Gemini CLI must be checked against each tool's current documentation; they are recorded as unverified until someone connects a real client.
