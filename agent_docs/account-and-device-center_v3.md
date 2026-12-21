# Feature: Account and device center

**Phase:** V3 (feature 12)
**Status:** Done
**Date:** 2026-12-20

## What was built

- **Settings → Account:** a Devices list (rename, sign out, remove, forget, notifications off, sign out all other devices), recent security activity, data export, account deletion, and a small AI summary.
- **Data export:** one ZIP of the person's own things (notes and journal as Markdown, canvases, JSON, attached files), downloadable for 24 hours.
- **Deletion:** ask, 7 days to cancel after signing in again, then a sweep removes every row and stored file. A test searches every table for the person's id and email.

## Why

Deleting an account used to leave the person's files in the bucket, and there was no way to take data out or see where you were signed in. See [ADR 0023](../docs/decisions/0023-account-devices-export-deletion.md) and the reality check in the [spec](../specs/v3/features/12-account-and-device-center.md).

## What was deferred

- Restore after deletion, ownership transfer, import, 2FA, new-device alerts, geolocation.
- Export is built in memory: attached files stop at 200 MB (the rest are named in `README.txt`).
- Sign-in methods page and backup retention wording are unchanged (feature 13).

## Related files

- `src/modules/account/`: devices, security events, export (and `export-build.ts`), deletion, job handlers
- `src/lib/account/pure.ts`: limits and pure rules (IP prefix, file names, size cap)
- `src/db/schema/account.ts`, `drizzle/migrations/0035_account_center.sql`
- `src/actions/account.ts`, `src/app/api/account/export/[id]/route.ts`
- `src/components/account/`: the page sections, deletion banner, `device-registrar.tsx`
- `tests/integration/account.test.ts`, `e2e/account.spec.ts`

## Hand-off notes

- **Deletion only happens if jobs run** (a cron calling the tick with `JOBS_TICK_SECRET`, or a worker). Without it, accounts stay scheduled for ever.
- **A new table with `user_id` needs `ON DELETE CASCADE`** (a test fails otherwise). A new kind of stored object must live under `u/{userId}/` or `voice/{userId}/`, or be added to the sweep. A new table holding a person's own content should also be added to `export-build.ts` (no test catches that).
- A device id is a label, never a credential. Every device query is keyed by (person, id).
- Better Auth's own `delete-user` endpoint is off on purpose: it would skip the grace period and leave files behind.
- `changeEmail` and `changePassword` now need a session under 10 minutes old (`requireFreshSession` in `src/lib/session.ts`).
- Migration 0035 has to be applied before this code is deployed.
