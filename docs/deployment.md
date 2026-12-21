# Deployment

How a change reaches production. Decision and reasons: [ADR 0024](decisions/0024-observability-and-production-topology.md). Nothing here has run on a real host yet; the first deploy will show what the host needs. See [runbook.md](runbook.md) for what is proven.

## The shape

One image (`ghcr.io/<owner>/dayboard:sha-<commit>`) runs as four commands: `web`, `migrate` (one shot), `worker` and `collab`. [../docker-compose.prod.yml](../docker-compose.prod.yml) puts them behind Caddy ([../deploy/Caddyfile](../deploy/Caddyfile)) on one host. The database is managed (Neon or similar) by default; `--profile with-db` adds PostgreSQL and a daily backup to the same host.

```text
Internet -> Caddy (HTTPS) -> web       (Next.js, /api/health, /api/health/ready, /api/metrics)
                          -> collab    (WebSocket, /collab)
            worker (no port; jobs, events, automations, agents)  -> PostgreSQL
```

## Environments

|             | staging                                 | production                                                    |
| ----------- | --------------------------------------- | ------------------------------------------------------------- |
| Deploys     | every merge to `main`, after CI passes  | the **same image**, after a reviewer approves the environment |
| Database    | its own, never production data          | the real one                                                  |
| Secrets     | its own set, not copied from production |                                                               |
| AI provider | the mock, or a low-limit key            | the real one                                                  |

Staging must never point at the production database, and drills refuse a non-local `DATABASE_URL` unless `DRILL_ALLOW_REMOTE=1` is set (staging only).

## One-time setup

1. Create the host with Docker and Compose, and a DNS name pointing at it.
2. Copy [../deploy/production.env.example](../deploy/production.env.example) to `production.env` on the host. Fill every required value; the app refuses to start in production with missing or short secrets.
3. In GitHub, create the `staging` and `production` environments. Add per environment the secrets `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY` and the variables `DEPLOY_DIR` and `APP_URL`. Require reviewers on `production`. Set the repository variable `DEPLOY_ENABLED` to `true` last: until then the deploy workflow does nothing.

## What a deploy does

Order: migrate, then web, worker, collab, then the smoke script, then (for production) promote. If the smoke script fails the deploy stops and the previous tag stays in `.previous-tag` on the host. Migrations are **expand-only** (add, never remove or rename in the same release), which is what makes an image-only rollback safe. A migration that removes something ships in a later release, after no running image uses it.

## Rolling back

Run the Rollback workflow with the environment and the earlier tag, or follow [runbook.md#roll-back](runbook.md#roll-back).

## Secrets and rotation

Every secret has a `_PREVIOUS` twin for rotation without downtime: see [runbook.md#rotate-a-secret](runbook.md#rotate-a-secret). Do not put secrets in the repository: gitleaks blocks them in CI.

## CI

[../.github/workflows/ci.yml](../.github/workflows/ci.yml), in order: frozen install and lockfile check, `pnpm audit` gate (allow-list with expiry in `.github/audit-allowlist.json`), gitleaks, lint, typecheck, unit, integration, build, bundle check, container build, Trivy image scan, CycloneDX SBOM, end-to-end on the built stack, image push on `main`. Dependabot opens weekly update pull requests.
