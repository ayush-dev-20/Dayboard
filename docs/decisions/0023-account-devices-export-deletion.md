# 0023. Account: device model, export format and ZIP library, deletion with a grace period and a ledger

**Status:** Accepted
**Date:** 2026-12-20
**Phase:** V3

## Context

V3 feature 12 adds devices, a security log, a workspace export and a safe account deletion. Better Auth owns sessions and users and its tables must not be changed or written directly. Production is serverless (Vercel, Neon, a versioned B2 bucket) with jobs run by a cron tick that is often hours late. Deleting an account today removes the database rows and leaves the person's files in the bucket.

## Decision

- **Devices are a side model.** `devices` (id made by the browser, the same id push uses) and `session_devices` (session → device, cascading both ways). A device id is a label, never a credential; an id that belongs to someone else is ignored and replaced. A session with no link shows as an unknown device.
- **Security events** are a small table of our own: kind, a preformatted device label, a truncated IP prefix, a time. No raw user-agent, email or token. Kept 90 days.
- **Export** is one ZIP, built by the job `account.export`, stored under `u/{userId}/exports/`, readable for 24 hours through an owner-checked route that redirects to a short-lived signed URL. The request also runs the job with `after()` so it does not wait for the cron. Notes are Markdown with front matter; structured data is JSON; canvases are `.excalidraw`.
- **ZIP library: `fflate`** (MIT, no dependencies, ~30 kB). `archiver` is larger and built around Node streams we do not need; a hand-written store-only ZIP would be our code to get wrong. The ZIP is built in memory, so attached files are capped at 200 MB (the rest are listed in `README.txt`).
- **Deletion is two steps.** A request writes `pending_deletions` (7 days), revokes every session and MCP token and emails a notice. Cancelling is a button after signing in again; there is no cancel token. A scheduled job then claims due rows (so a late cancel cannot race it) and: deletes the storage prefixes `u/{id}/` and `voice/{id}/`; disconnects calendars; scrubs mentions of the person in other people's comments; deletes their verification rows and invitations addressed to them; removes the user through Better Auth's internal adapter (everything else cascades; `verification` rows are the one Better Auth table written directly, because it cannot find them by person); and writes a `deletion_ledger` row that holds no personal data.
- **Completeness is tested, not assumed:** an integration test seeds the workspace, deletes, and searches every column of every table for the id; a schema test fails when a new `user_id` column has no cascade.
- **Stays out:** restoring an account, ownership transfer, import, per-person AI keys, new-device alerts, geolocation.

## Alternatives considered

- **Extra columns on Better Auth's `session` table:** regenerating the schema would fight them.
- **Delete at once, as before:** no way back from a mistake or a stolen session.
- **A signed "cancel" link in the email:** a new way to act on an account without signing in.
- **Stream the export through a request:** ties up a function and breaks on a slow connection.
- **Multipart streaming upload for a 2 GB export:** still bounded by the function's 60 s, for a size no account can reach.

## Consequences

- A deployment needs a cron tick or a worker, or scheduled deletions never happen.
- A new table holding a person's id must cascade, or the tests fail.
- A new kind of stored object must live under one of the two prefixes, or be added to the sweep.
