# Feature: Scale, reliability and observability

**Phase:** V3 (feature 13)
**Status:** Done in code; **not yet run on real infrastructure** (no staging host, no Docker here)
**Date:** 2026-12-21

## What was built

- **Follow one request:** every request, job, event and collab session has a correlation id (reusing the context in `src/modules/events/context.ts`). Logs carry `component` and `correlationId`; action errors show "Reference XXXXX" (the last 5 characters of the id). Error messages are no longer logged outside development.
- **See the system:** `/api/health` (liveness), `/api/health/ready` (database, migrations, switched-on services), `/api/metrics` and the collab `/metrics` (Prometheus text, bearer `METRICS_TOKEN`), optional OpenTelemetry traces, and the operator page `/admin` (`ADMIN_EMAILS`, verified email, fresh session, no content).
- **Run it:** `docker-compose.prod.yml`, `deploy/Caddyfile`, `deploy/backup/*`, workflows `ci.yml`, `deploy.yml`, `rollback.yml`, Dependabot, gitleaks config, audit and lockfile checks, secret rotation with `_PREVIOUS` twins, security headers, AI cost estimates and a monthly per-person budget, and drills in `scripts/drills/` plus `scripts/smoke.mjs`.
- **Written down:** [ADR 0024](../docs/decisions/0024-observability-and-production-topology.md), `docs/runbook.md`, `deployment.md`, `infrastructure.md`, `costs.md`, `docs/observability/` (alerts, two dashboards).

## Why

Features 04 to 12 made the app several processes (web, worker, collab) handling shared and automated work; nobody could see them or follow a failure. The spec assumed V1 feature 06 (production DevOps) and V2 feature 16 had delivered CI, Caddy, backups and a runbook; they had not (see the spec's section 0), so this feature built them. Reasons for each choice are in the ADR.

## What was deferred

- Everything that needs a real host: staging deploy, promotion, rollback rehearsal, WebSocket reconnect against a deployed stack, failure injection, real RTO and RPO, Trivy, gitleaks, SBOM, the image build. The files exist and were checked only for syntax and by reading.
- A strict nonce-based CSP; a per-query database histogram and a pool-wait gauge; scaling collab beyond one instance; alert delivery.
- The AI price table in `src/lib/ai/pricing.ts` is hand-entered (2026-12-21) and unverified.

## Related files

- `src/lib/observability/`: metrics, health, secrets, rate limiter, tracing, support code, db-backed metrics
- `src/lib/logger.ts`, `src/lib/api-route.ts`, `src/lib/actions.ts`, `src/proxy.ts`: where ids, spans and counters are attached
- `src/modules/admin/`, `src/app/(app)/admin/page.tsx`: the operator page
- `docs/observability/alerts.yml`: alert rules; `tests/unit/observability-docs.test.ts` keeps them true
- `tests/unit/tenant-isolation-static.test.ts` and `owner-scope-baseline.json`: the route-guard check and the owner-filter ratchet (lower the baseline when you fix a query; it must not rise)
- `scripts/drills/{queue.ts,ws-load.ts,load.mjs,guard.ts}`: drills (never against production; `guard.ts` refuses non-local databases)

## Hand-off notes

- Run integration tests with a Postgres on the port you use, e.g. `E2E_DATABASE_URL=postgres://localhost:5433/dayboard_test` on this machine (Postgres 18 is on 5433; 14 holds 5432).
- Never log `error.message`, note text, titles or memory text; the integration log-leak test (`tests/integration/observability.test.ts`) will fail if you do. New metric labels must be on the allow-list in `metrics.ts`.
- `/admin` shows a not-found screen to non-operators but the HTTP status can be 200 (the app layout has streamed already); the e2e test checks the screen, not the status.
- Rotation twins: `COLLAB_TOKEN_SECRET`, `COLLAB_INTERNAL_SECRET`, `JOBS_TICK_SECRET`, `METRICS_TOKEN` (each with `_PREVIOUS`), all 32 or more characters.
- Dependencies were raised for security (Next 16.4.6, zod 4.6.7, overrides); keep `pnpm audit` and `node scripts/ci/audit-check.mjs` clean.
- Note: the V1 feature `production-devops_v1.md` hand-off is missing from `agent_docs/` (README item 6 lists it but no file exists), which is why this feature had to build the deploy pieces.
- Related: [realtime-collaboration_v3.md](realtime-collaboration_v3.md), [background-worker-and-jobs_v2.md](background-worker-and-jobs_v2.md), [domain-events-and-outbox_v3.md](domain-events-and-outbox_v3.md), [account-and-device-center_v3.md](account-and-device-center_v3.md).
