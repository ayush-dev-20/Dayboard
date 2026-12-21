# 0024. Observability, the operator page and the production topology

**Status:** Accepted
**Date:** 2026-12-21
**Phase:** V3

## Context

V3 feature 13 asks that every unit of work can be followed, that the owner can see the system, and that production has a stated topology, a staging environment, CI checks and rehearsed recovery. When this was written the repository held a `Dockerfile` and a local `docker-compose.yml`, but none of the V1 feature 06 or V2 feature 16 deliverables the spec says it reuses: no CI workflow, no Caddy file, no production Compose file, no `docs/deployment.md`, no runbook, no backup script. Production today is serverless (Vercel, Neon, a B2 bucket); the long-lived worker and collaboration service only exist in Compose.

## Decision

- **Correlation ids** reuse the `AsyncLocalStorage` context that domain events already own (`src/modules/events/context.ts`). The logger reads it, so every log line carries `correlationId` without call sites changing. The proxy creates a UUID v7 for each request (or keeps a valid `x-request-id` from Caddy) and echoes it in the response header. Route Handlers open the context with `withRequest`; Server Actions already do (`runAction`).
- **Support code.** An error shown to a person carries a short "Reference" taken from the last characters of the correlation id. It is derived, never stored, and never contains a stack.
- **Metrics: `@prometheus-io/client`, not `prom-client`.** The spec names `prom-client`; npm now marks it deprecated in favour of `@prometheus-io/client` (same upstream repository, Apache-2.0, same API). We use the maintained package. Metrics come in two kinds:
  - **In-process** counters and histograms in the web process (HTTP, AI calls, storage), and a separate set in the collaboration service, which serves its own `/metrics` on its internal port with the same token. Prometheus scrapes both.
  - **Derived from the database at scrape time** for everything the worker and other processes produce (job and event backlog, oldest pending age, dead letters, heartbeat age, automation and agent runs by status, approval waits). The worker has no HTTP port and should not gain one; the database is the one place all processes already share, and the queries are small, indexed and cached for 15 seconds.
  - Labels come from a fixed allow-list (feature, status, route group, tool name, queue, job type). Anything else is refused by `labelled()` at runtime and by a unit test.
  - `/api/metrics` is off unless `METRICS_TOKEN` is set. A request must send it as a bearer token. A previous value is accepted too (`METRICS_TOKEN_PREVIOUS`), for rotation.
- **Traces: `@vercel/otel`**, registered in `instrumentation.ts` only when an OTLP endpoint is configured. Sampling is 1% in production and 100% elsewhere (`OTEL_TRACES_SAMPLER_ARG` overrides). Unset endpoint means no tracing code runs.
- **No hosted observability dependency.** Dashboards and alert rules are files under `docs/observability/`; the app runs without them.
- **The operator page** is `/admin`, read-only and content-free. Access is an environment list (`ADMIN_EMAILS`), verified emails only, with a fresh session. There is no admin role in the database. It reads aggregate counts through one module (`src/modules/admin/`) whose result type has no free-text fields, and a test walks the result for strings that look like content.
- **Production topology:** Caddy → web, collab; PostgreSQL; worker; object storage. One image, several commands. **One instance of each** until measurements say otherwise; if collab ever needs two, it gets a shared pub/sub layer and sticky WebSocket routing, decided in a new ADR then. The serverless-lite profile (Vercel) keeps working without live editing and with tick-mode jobs.
- **Because feature 06 and V2 feature 16 never shipped their files, this feature adds the minimum itself:** `docker-compose.prod.yml`, `deploy/Caddyfile`, `.github/workflows/ci.yml` (and a staging/production deploy workflow), a Dependabot config, a nightly backup script, and the deployment and runbook documents. They are written to the spec but have **not been run against a real host** from the machine this was built on (no Docker, no registry, no server); the runbook records each drill as "not yet run" until someone runs it.
- **Staging** is a separate Compose project with its own database, bucket, secrets and domain, deployed from the same image digest that production later receives. No production data is ever copied; `db:seed` fills it.
- **Security headers** are set in `next.config.ts`: `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and a minimal CSP that needs no nonce (`frame-ancestors 'none'`, `base-uri 'self'`, `object-src 'none'`, `form-action 'self'`). A full `script-src` policy is **not** added: Next.js, the service worker and Excalidraw need a nonce pipeline that deserves its own change and its own tests. HSTS is set by Caddy, which terminates TLS.
- **Secret rotation:** every shared secret has a `_PREVIOUS` twin accepted for verification only (`COLLAB_TOKEN_SECRET`, `COLLAB_INTERNAL_SECRET`, `JOBS_TICK_SECRET`, `METRICS_TOKEN`). New tokens are always signed with the current one.
- **Cost:** a dated price table in `src/lib/ai/pricing.ts`, an estimate per call at read time (no schema change: `ai_usage` already stores tokens), and an optional per-person monthly budget (`AI_MONTHLY_BUDGET_PER_USER`, in US dollars) that switches off the heavy features until the month ends.

## Alternatives considered

- **Keep `prom-client`.** Deprecated; we would be adopting a dead package.
- **Push worker metrics to the web process, or give the worker a port.** More moving parts, and a worker that is down is exactly when its numbers matter most. Reading the shared database is simpler and survives a dead worker.
- **A hosted APM (Datadog, Sentry, Grafana Cloud).** A paid dependency and a data-egress risk for a product whose rule is that private content never leaves; the spec also rules it out.
- **A strict nonce-based CSP now.** Right goal, wrong change: it touches every page and the service worker. Left as follow-up work.
- **Kubernetes or Terraform now.** Out of scope for the spec; documented as modules to write later.

## Consequences

- Every log line can be traced to a request, job or run with no call-site changes, but code that logs outside any context (startup, the collab process) shows a null correlation id by design.
- Operators scrape two endpoints (web and collab) and read the rest from dashboards fed by the database metrics. A dead worker shows as a growing backlog and an old heartbeat, not as a missing metric.
- The deployment files exist but are unproven on real infrastructure. The first real deploy will find problems; the runbook says so and the hand-off lists exactly what was and was not run.
- `@vercel/otel` pulls in the OpenTelemetry SDK packages as peers. They are loaded only when tracing is switched on.
