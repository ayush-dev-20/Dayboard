# Observability

How Dayboard is watched in production. The decision and its reasons are in [ADR 0024](../decisions/0024-observability-and-production-topology.md); what to do when an alert fires is in [../runbook.md](../runbook.md).

## What is exposed

| Where                   | What                                                                                                    | Protected by                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `GET /api/health`       | Liveness. Always 200 while the process runs. Never touches the database.                                | Public                                                                   |
| `GET /api/health/ready` | Readiness. Database reachable and migrated, plus the services that are switched on. 503 when not ready. | Public; says only which check failed                                     |
| `GET /api/metrics`      | Prometheus text.                                                                                        | `Authorization: Bearer $METRICS_TOKEN` (404 when no token is configured) |
| collab `GET /metrics`   | The collaboration service's own numbers.                                                                | Same token                                                               |
| `/admin`                | Operator page: queues, workers, AI cost, storage. No content.                                           | `ADMIN_EMAILS`, verified email, fresh session; anyone else sees a 404    |
| Logs                    | JSON lines on stdout with `component` and `correlationId`.                                              | The host's log store                                                     |
| Traces                  | OpenTelemetry, only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set (1% sampled in production).               | Your collector                                                           |

Queue, run and AI-usage numbers are read from the database at scrape time (cached 30 s), because the worker has no HTTP port. Request, rate-limit, storage and AI-call counters live in the web process, so scrape every web instance.

## Files here

- [alerts.yml](alerts.yml): the alert rules, each with a runbook link.
- [dashboard-infrastructure.json](dashboard-infrastructure.json) and [dashboard-product.json](dashboard-product.json): Grafana dashboards (import them; they use the default data source).

Prometheus scrape config, for one web service and one collab service:

```yaml
scrape_configs:
  - job_name: dayboard-web
    metrics_path: /api/metrics
    authorization: { credentials_file: /etc/prometheus/dayboard-metrics-token }
    static_configs: [{ targets: ["app.example.com"] }]
    scheme: https
  - job_name: dayboard-collab
    metrics_path: /metrics
    authorization: { credentials_file: /etc/prometheus/dayboard-metrics-token }
    static_configs: [{ targets: ["collab:1234"] }]
rule_files: ["/etc/prometheus/dayboard-alerts.yml"]
```

## Rules for new metrics

- Labels come from the allow-list in `src/lib/observability/metrics.ts`. A value that looks like an id, an email or free text becomes `other`. Never label by person, note, title or text.
- Add the metric name here only if it is used in an alert or a dashboard; `tests/unit/observability-docs.test.ts` fails when a name in these files does not exist in the code, or an alert lacks a runbook anchor.

## Not covered

Delivery of alerts (email, chat) is the operator's choice. There is no per-query database histogram and no connection-wait gauge; `dayboard_db_ping_seconds` stands in for database saturation.
