# Costs

Infrastructure cost is tracked **by hand** against provider invoices; the free tiers have no billing API. AI cost is estimated by the app.

## AI (estimated by the app)

`src/lib/ai/pricing.ts` holds a price table in US dollars per million tokens, dated 2026-12-21 and **entered by hand and not yet verified against the providers' price pages**. A model that is not in the table is shown as "unpriced", never as zero. The `/admin` page and the `dayboard_ai_cost_usd_24h` metric show cost per feature per day. `AI_MONTHLY_BUDGET_PER_USER` (optional, in dollars) turns the heavy AI features off for the rest of the month for a person who passes it. Update the table whenever a provider changes prices or a model is added.

## Infrastructure (fill in from invoices)

| Month   | Compute          | Database            | Storage  | Bandwidth | Observability | Total | Notes                                            |
| ------- | ---------------- | ------------------- | -------- | --------- | ------------- | ----- | ------------------------------------------------ |
| 2026-12 | not yet deployed | Neon (current plan) | none yet | none      | none          |       | Staging and the production host do not exist yet |

Review monthly. If the total passes the budget you set, look first at AI cost per feature, then at database size.
