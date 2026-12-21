# Infrastructure

What runs where, and why. Keep it in step with [../docker-compose.prod.yml](../docker-compose.prod.yml). Costs: [costs.md](costs.md).

| Piece                  | What                              | Scales by                   | Notes                                                                                                                                                     |
| ---------------------- | --------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Caddy                  | HTTPS, routing                    | one                         | Sends `/collab` to the collaboration service and everything else to the web app                                                                           |
| web                    | Next.js server                    | more instances behind Caddy | Stateless. The in-process counters and limiters are per instance, so scrape every instance and expect limits to be per instance                           |
| worker                 | Jobs, events, automations, agents | more instances              | Safe to run two at once: jobs are claimed with leases. No HTTP port; its numbers come from the database                                                   |
| collab                 | Live editing (WebSocket)          | **one**                     | Holds open documents in memory; a second instance would split a document. Scale up the machine, not out, until a shared backplane is built (out of scope) |
| PostgreSQL             | All data                          | the provider's plan         | Managed by default. Each process keeps at most 3 connections (`src/db/client.ts`); total connections = 3 x (web + worker + collab instances)              |
| Object storage         | Attachments                       | the provider                | S3 compatible. The app counts storage calls; a failure pauses uploads                                                                                     |
| Prometheus and Grafana | Metrics and dashboards            | not included                | Optional; files in [observability/](observability/README.md). Nothing in the app depends on them                                                          |

Limits to remember: one collab instance; one host in the default compose file is a single point of failure (acceptable at this stage, stated in ADR 0024); the fixed-window rate limiters reset on restart.
