# Runbook

What to do when something is wrong, and what has been proven. Written for whoever is on call. Read [observability/README.md](observability/README.md) first for where to look.

## First five minutes (any incident)

1. `curl https://<app>/api/health/ready`. It says which check failed (`database`, `migrations`, a service) and nothing else.
2. Open `/admin` (needs your email in `ADMIN_EMAILS`): queue ages, worker heartbeat, AI errors, storage.
3. If a person quotes a **Reference** (five characters, shown in an error message as "Reference K7Q2M"), find their request: search the logs for a `correlationId` that ends with those characters (lower case, ignore the dashes). Every log line for that request, its job and its events carries the same id. Logs never hold note text, titles or error messages (outside development), so the reference tells you where it failed, not what the person wrote.
4. If the last deploy is the likely cause, [roll back](#roll-back) first and investigate after.

## Alerts

Rules are in [observability/alerts.yml](observability/alerts.yml).

### Alert: high error rate

More than 2% of route-handler requests ended 5xx for 5 minutes. Check readiness (database?), then the logs filtered to `level=error` for the most common `component` and `error` class. If it started with a deploy, roll back.

### Alert: database slow

A trivial query takes more than 500 ms. Check the provider's dashboard (CPU, connections, a long query), then `select * from pg_stat_activity where state <> 'idle'`. Each process keeps at most 3 connections (fixed in `src/db/client.ts`, sized for a small pooler), so look at the provider's connection count and plan before anything else, and add capacity if needed. The app keeps no connection-wait gauge, so this alert is the stand-in.

### Alert: job or event backlog

The oldest due job or event delivery has waited over 5 minutes. First see [worker missing](#alert-worker-missing). If workers are alive, look at `/admin` for a handler that fails repeatedly (retrying deliveries), and at the `dayboard_jobs` counts by status. A single failing handler retries with backoff and then lands in dead letters; it does not block the others. To drain faster, raise `WORKER_CONCURRENCY` by steps of 2 and watch the database.

### Alert: worker missing

No worker heartbeat for 2 minutes. `docker compose ... ps worker` and `logs --tail 100 worker`. Restart it (`up -d worker`); work that was in progress is retried when its lease expires, and nothing runs twice (proved by the queue drill below). If `WORKER_REQUIRED=true`, readiness also fails while there is no worker.

### Alert: collaboration service

Down, or a live edit has waited over 30 seconds to be saved, or a save failed. People can still edit: the editor falls back to the normal note save and the unsaved live state is kept in the browser. Check `logs collab`, restart it (`up -d collab`); editors reconnect on their own and no edit is lost or doubled (tested in feature 05, and by the WebSocket drill below). If saves fail, check the database first.

### Alert: storage failures

File uploads or downloads are failing. Uploads pause with a clear message, and exports fail with a clear state. Check the provider's status and the credentials (`S3_*`). Nothing is lost; attachments already stored are untouched.

### Alert: automations disabled

Several automations were switched off by the system (rate cap or repeated failure). That is the safety net working. Look in `/admin` for a spike, then in the logs for the failing action. People see a plain message and can turn their automation back on.

### Alert: AI provider errors

More than 20% of AI calls failed for 10 minutes. The model fallback (ADR 0004) is probably in use, which `dayboard_ai_fallbacks_total` shows. Check the provider's status page and the API key. In a long outage, switch `AI_PROVIDER` to another real provider if you have its key; do not use `mock` in production. Otherwise leave the plain errors, which tell people to try later.

### Alert: backup old

The last successful backup is older than 26 hours (the age file is written by `deploy/backup/backup.sh`). Run it by hand, read the error, and fix the cause (disk, credentials, a dump that came out too small). Then run a [restore drill](#restore-from-a-backup).

## Procedures

### Roll back

Migrations are expand-only, so the previous image runs against a newer database. Use the Rollback workflow (choose the environment and the earlier `sha-...` tag), or on the host: set `IMAGE_TAG` in `production.env` to the earlier tag and run `docker compose -f docker-compose.prod.yml --env-file production.env up -d`. Do **not** run a down migration. Check `/api/health/ready` (it stays ready: it only requires the database to have at least as many migrations as the image knows). Details: [deployment.md](deployment.md).

### Rotate a secret

For `COLLAB_TOKEN_SECRET`, `COLLAB_INTERNAL_SECRET`, `JOBS_TICK_SECRET` and `METRICS_TOKEN`:

1. Set `<NAME>_PREVIOUS` to the current value and `<NAME>` to a new value of 32 or more characters, then restart the services. Both are accepted.
2. Wait for sessions to roll over (collaboration tokens last minutes; wait an hour to be safe) and update callers of the jobs tick and metrics endpoints.
3. Remove `<NAME>_PREVIOUS` and restart.

`BETTER_AUTH_SECRET` is different: changing it signs everyone out.

### Restore from a backup

Backups are `pg_dump -Fc` files made daily by `deploy/backup/backup.sh` (managed databases such as Neon also offer point-in-time recovery; prefer it). To restore: create a **new** database, `pg_restore --no-owner --no-acl -d <new> <dump>`, start the app against it, run `node scripts/smoke.mjs https://<origin>`, then switch `DATABASE_URL`. Never restore over the live database. `deploy/backup/restore-drill.sh <dump>` does the restore into a throwaway database and reports the timing.

### Find a request by its reference

See step 3 of the first five minutes. In a log store that cannot do suffix search, copy the reference from the person, search for `correlationId` and take the one that ends with the five characters (lower case; Crockford base32 never uses `i`, `l`, `o` or `u`, so a typed `1` or `0` may be an `i`/`l` or `o`).

## What has been proven, and what has not

Be honest here: a drill is "done" only when it was run on real infrastructure. Today (2026-12-21) nothing has been run on a staging host, because none exists yet.

| Drill                                                              | Result                                                                                                                                                                                                                      | Where it ran                                        | Date       |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ---------- |
| Queue behaviour (`pnpm drill:queue`)                               | Passed. 300 jobs drained in 2.1 s (145 jobs/s) with 2 workers x 4 slots; nothing lost, nothing run twice, nothing finished twice; 5 interrupted jobs re-ran and finished once.                                              | **Local** Postgres 18 on a laptop, not staging      | 2026-12-21 |
| WebSocket load (`pnpm drill:ws`)                                   | Passed. 50 documents x 4 editors = 200 connections in 0.7 s; 250 edits, update latency p50 23 ms, p95 28 ms; every note saved within 0.4 s of the last edit.                                                                | **Local**, service in the same process, not staging | 2026-12-21 |
| HTTP load (`pnpm drill:load`)                                      | Passed at 50 connections for 10 s: `/api/health` 1060 req/s (p97.5 82 ms), `/api/health/ready` 1020 req/s (p97.5 69 ms), `/sign-in` 222 req/s (p97.5 372 ms). Signed-in pages were **not** loaded (needs a session cookie). | **Local** production build, not staging             | 2026-12-21 |
| Smoke script (`pnpm drill:smoke`)                                  | Passed 9 of 9 against the local production build.                                                                                                                                                                           | **Local**                                           | 2026-12-21 |
| Backup and restore (`restore-drill.sh`)                            | Passed. 14.7 MB dump took 2 s; restore into a clean database took 8 s; 36 migrations present. **RTO and RPO for a real environment are not measured.**                                                                      | **Local** test database                             | 2026-12-21 |
| WebSocket reconnect against the deployed stack                     | Not run                                                                                                                                                                                                                     |                                                     |            |
| Rollback of the image after a migration                            | Not run (the workflow exists, untested)                                                                                                                                                                                     |                                                     |            |
| Failure injection (database, storage, AI provider, event consumer) | Not run on infrastructure. The readiness and error paths are covered by integration tests.                                                                                                                                  |                                                     |            |
| Staging deploy and promote                                         | Not run (`deploy.yml` has never executed)                                                                                                                                                                                   |                                                     |            |
| Image build and scan (Trivy), SBOM, secret scan (gitleaks)         | Not run: Docker, Trivy and gitleaks are not installed on the development machine; the CI workflow will run them.                                                                                                            |                                                     |            |

Load targets: p95 under 400 ms at 50 concurrent users on the staging size; update latency p95 under 500 ms. Note saves, comments and automation triggers are Server Actions or event-driven and cannot be hit as plain HTTP, so the load drill does not cover them; they are covered by the integration tests, the queue drill and the WebSocket drill.

Dependency audit (2026-12-21): `pnpm audit` shows no critical or high advisories after the Next.js 16.4.6 and zod 4.6.7 updates; five moderate and one low remain, listed in `.github/audit-allowlist.json` only when they are accepted (the list is empty now).
