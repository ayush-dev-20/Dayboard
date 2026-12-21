import "server-only";
import { Registry } from "@prometheus-io/client";
import { logger } from "@/lib/logger";
import { gauge, webMetrics } from "@/lib/observability/metrics";
import { getOperatorStats, type OperatorStats } from "@/modules/admin/stats";

// The metrics that other processes produce, read from the database when Prometheus scrapes (ADR 0024). The worker has no
// HTTP port, so its queue, heartbeat and run numbers are not in its own memory; they are in the tables it writes. The same
// snapshot feeds the operator page, so the two never disagree.

function build(registry: Registry) {
  return {
    eventDeliveries: gauge(registry, {
      name: "dayboard_event_deliveries",
      help: "Event deliveries by status.",
      labelNames: ["status"] as const,
    }),
    eventOldestPending: gauge(registry, {
      name: "dayboard_event_oldest_pending_seconds",
      help: "Age of the oldest event delivery waiting to run. Zero when nothing waits.",
    }),
    eventRetrying: gauge(registry, {
      name: "dayboard_event_deliveries_retrying",
      help: "Deliveries that have failed at least once and are not finished.",
    }),
    jobs: gauge(registry, {
      name: "dayboard_jobs",
      help: "Background jobs by queue and status.",
      labelNames: ["queue", "status"] as const,
    }),
    jobOldestPending: gauge(registry, {
      name: "dayboard_job_oldest_pending_seconds",
      help: "Age of the oldest due job still waiting. Zero when nothing waits.",
    }),
    jobDuration: gauge(registry, {
      name: "dayboard_job_duration_seconds",
      help: "Average run time of jobs finished in the last hour, by type.",
      labelNames: ["job_type"] as const,
    }),
    heartbeatAge: gauge(registry, {
      name: "dayboard_worker_heartbeat_age_seconds",
      help: "Seconds since any worker last reported. -1 when no worker has ever reported.",
    }),
    workers: gauge(registry, {
      name: "dayboard_workers",
      help: "Worker processes with a heartbeat row.",
    }),
    automationRuns: gauge(registry, {
      name: "dayboard_automation_runs_24h",
      help: "Automation runs started in the last day, by status.",
      labelNames: ["status"] as const,
    }),
    automationsDisabled: gauge(registry, {
      name: "dayboard_automations_disabled",
      help: "Automations switched off by the system, by reason (RATE_CAP, REPEATED_FAILURE, INVALID) or by the person.",
      labelNames: ["reason"] as const,
    }),
    approvalsPending: gauge(registry, {
      name: "dayboard_approvals_pending",
      help: "Approval requests waiting for a decision.",
    }),
    approvalOldest: gauge(registry, {
      name: "dayboard_approval_oldest_pending_seconds",
      help: "Age of the oldest approval request still waiting.",
    }),
    approvalWait: gauge(registry, {
      name: "dayboard_approval_wait_seconds_avg",
      help: "Average time to decide an approval request, over the last day.",
    }),
    agentRuns: gauge(registry, {
      name: "dayboard_agent_runs_24h",
      help: "Agent runs started in the last day, by status.",
      labelNames: ["status"] as const,
    }),
    agentToolCalls: gauge(registry, {
      name: "dayboard_agent_tool_calls_24h",
      help: "Agent tool calls in the last day, by tool and outcome.",
      labelNames: ["tool", "status"] as const,
    }),
    aiCalls: gauge(registry, {
      name: "dayboard_ai_calls_24h",
      help: "AI calls in the last day across every process, by feature (rate-limited attempts are not counted).",
      labelNames: ["feature"] as const,
    }),
    aiCost: gauge(registry, {
      name: "dayboard_ai_cost_usd_24h",
      help: "Estimated AI cost in US dollars over the last day, by feature.",
      labelNames: ["feature"] as const,
    }),
    storageBytes: gauge(registry, {
      name: "dayboard_storage_bytes",
      help: "Bytes of stored files (ready attachments).",
    }),
    storageLimit: gauge(registry, {
      name: "dayboard_storage_limit_bytes",
      help: "The total storage limit. Absent when storage is off.",
    }),
    accounts: gauge(registry, {
      name: "dayboard_accounts",
      help: "Accounts by kind: total, active_7d, active_30d, pending_deletion.",
      labelNames: ["kind"] as const,
    }),
    dbPing: gauge(registry, {
      name: "dayboard_db_ping_seconds",
      help: "Round trip of one trivial query at scrape time.",
    }),
    dbPoolMax: gauge(registry, {
      name: "dayboard_db_pool_max",
      help: "Connections this process may open.",
    }),
  };
}

type DbGauges = ReturnType<typeof build>;
const holder = globalThis as { __dayboardDbGauges?: DbGauges };

function gauges(): DbGauges {
  if (!holder.__dayboardDbGauges) holder.__dayboardDbGauges = build(webMetrics().registry);
  return holder.__dayboardDbGauges;
}

/** Writes the snapshot into the gauges, replacing last scrape's values (a status that went to zero disappears). */
export function applyStats(g: DbGauges, s: OperatorStats): void {
  for (const m of Object.values(g)) m.reset();
  for (const [status, n] of Object.entries(s.events.byStatus)) g.eventDeliveries.set({ status }, n);
  g.eventOldestPending.set({}, s.events.oldestPendingSeconds ?? 0);
  g.eventRetrying.set({}, s.events.retrying);
  for (const r of s.jobs.byQueueStatus) g.jobs.set({ queue: r.queue, status: r.status }, r.count);
  g.jobOldestPending.set({}, s.jobs.oldestPendingSeconds ?? 0);
  for (const r of s.jobs.avgSecondsByType) g.jobDuration.set({ job_type: r.type }, r.seconds);
  g.heartbeatAge.set({}, s.worker.heartbeatAgeSeconds ?? -1);
  g.workers.set({}, s.worker.count);
  for (const [status, n] of Object.entries(s.automations.runsLastDay))
    g.automationRuns.set({ status }, n);
  for (const [reason, n] of Object.entries(s.automations.disabledByReason))
    g.automationsDisabled.set({ reason }, n);
  g.approvalsPending.set({}, s.automations.approvalsPending);
  g.approvalOldest.set({}, s.automations.oldestApprovalPendingSeconds ?? 0);
  g.approvalWait.set({}, s.automations.avgApprovalWaitSeconds ?? 0);
  for (const [status, n] of Object.entries(s.agents.runsLastDay)) g.agentRuns.set({ status }, n);
  for (const r of s.agents.toolCallsLastDay)
    g.agentToolCalls.set({ tool: r.tool, status: r.status }, r.count);
  for (const r of s.ai.byFeatureLastDay) {
    g.aiCalls.set({ feature: r.feature }, r.calls);
    g.aiCost.set({ feature: r.feature }, r.costUsd);
  }
  g.storageBytes.set({}, s.storage.usedBytes);
  if (s.storage.limitBytes !== null) g.storageLimit.set({}, s.storage.limitBytes);
  g.accounts.set({ kind: "total" }, s.accounts.total);
  g.accounts.set({ kind: "active_7d" }, s.accounts.active7);
  g.accounts.set({ kind: "active_30d" }, s.accounts.active30);
  g.accounts.set({ kind: "pending_deletion" }, s.accounts.pendingDeletions);
  g.dbPing.set({}, s.database.pingMs / 1000);
  g.dbPoolMax.set({}, s.database.poolMax);
}

/** The whole text for a scrape: the in-process metrics, with the database-derived ones refreshed first. */
export async function renderMetrics(): Promise<{ body: string; contentType: string }> {
  const metrics = webMetrics();
  try {
    applyStats(gauges(), await getOperatorStats());
  } catch (error) {
    // The database being down must not take the metrics endpoint with it: serve what is in memory, and let the
    // absent database gauges (and the failing readiness check) say why. The log says it too.
    logger.warn("metrics: database figures unavailable", { error });
  }
  return { body: await metrics.registry.metrics(), contentType: metrics.registry.contentType };
}
