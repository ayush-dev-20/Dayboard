import {
  Counter,
  Gauge,
  Histogram,
  Registry,
  collectDefaultMetrics,
  type CounterConfiguration,
  type GaugeConfiguration,
  type HistogramConfiguration,
} from "@prometheus-io/client";

// The in-process metrics of one process (V3 feature 13 §3, ADR 0024). The web process and the collaboration service each
// have their own registry. Numbers that other processes produce (queues, runs) are read from the database at scrape time
// instead, in `db-metrics.ts`.
//
// Labels are bounded on purpose: this list is the only set a metric may use, and a value that looks like an id, an email
// or free text is replaced by "other", so a metric can never carry a person or their content.

export const ALLOWED_LABELS = [
  "route_group",
  "status_class",
  "status",
  "feature",
  "tool",
  "outcome",
  "queue",
  "job_type",
  "direction",
  "kind",
  "version",
  "git_sha",
  "consumer",
  "reason",
] as const;
export type MetricLabel = (typeof ALLOWED_LABELS)[number];

const ALLOWED = new Set<string>(ALLOWED_LABELS);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const SAFE_VALUE = /^[A-Za-z0-9_.:\-]{1,48}$/;

/** Throws when a metric is declared with a label outside the allow-list. Runs when the module loads, so a bad label fails at once. */
export function assertAllowedLabels(names: readonly string[] | undefined): void {
  for (const name of names ?? []) {
    if (!ALLOWED.has(name)) throw new Error(`metric label "${name}" is not on the allow-list`);
  }
}

/** A label value that is safe to publish: short, plain, and not an id or an address. Anything else is "other". */
export function safeLabelValue(value: unknown): string {
  const text = String(value ?? "");
  if (UUID.test(text) || text.includes("@") || !SAFE_VALUE.test(text)) return "other";
  return text;
}

// The client types label values with a conditional type that a generic `L` cannot satisfy, so the cleaned object is
// returned as `never`: it is exactly the record the client wants, built from names that were checked when the metric was made.
function cleanLabels(labels: Partial<Record<string, unknown>>): never {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(labels)) out[key] = safeLabelValue(value);
  return out as never;
}

/** The class of an HTTP status, as a bounded label. */
export function statusClass(status: number): string {
  return `${Math.floor(status / 100)}xx`;
}

export type Metrics = ReturnType<typeof createMetrics>;

export function counter<L extends MetricLabel>(
  registry: Registry,
  config: Omit<CounterConfiguration<L>, "registers"> & { labelNames?: readonly L[] },
) {
  assertAllowedLabels(config.labelNames);
  const metric = new Counter<L>({
    ...config,
    // The client rejects an explicit `labelNames: undefined`, so the key is only present when there are labels.
    ...(config.labelNames ? { labelNames: [...config.labelNames] as L[] } : {}),
    registers: [registry],
  });
  return {
    inc: (labels: Partial<Record<L, unknown>> = {}, by = 1) => metric.inc(cleanLabels(labels), by),
    metric,
  };
}

export function gauge<L extends MetricLabel>(
  registry: Registry,
  config: Omit<GaugeConfiguration<L>, "registers"> & { labelNames?: readonly L[] },
) {
  assertAllowedLabels(config.labelNames);
  const metric = new Gauge<L>({
    ...config,
    // The client rejects an explicit `labelNames: undefined`, so the key is only present when there are labels.
    ...(config.labelNames ? { labelNames: [...config.labelNames] as L[] } : {}),
    registers: [registry],
  });
  return {
    set: (labels: Partial<Record<L, unknown>>, value: number) =>
      metric.set(cleanLabels(labels), value),
    reset: () => metric.reset(),
    metric,
  };
}

export function histogram<L extends MetricLabel>(
  registry: Registry,
  config: Omit<HistogramConfiguration<L>, "registers"> & { labelNames?: readonly L[] },
) {
  assertAllowedLabels(config.labelNames);
  const metric = new Histogram<L>({
    ...config,
    // The client rejects an explicit `labelNames: undefined`, so the key is only present when there are labels.
    ...(config.labelNames ? { labelNames: [...config.labelNames] as L[] } : {}),
    registers: [registry],
  });
  return {
    observe: (labels: Partial<Record<L, unknown>>, seconds: number) =>
      metric.observe(cleanLabels(labels), seconds),
    metric,
  };
}

const SECONDS = [0.005, 0.025, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];

/** The web process's metrics. Created once per process (see `webMetrics`). */
function createMetrics(registry: Registry) {
  return {
    registry,
    httpRequests: counter(registry, {
      name: "dayboard_http_requests_total",
      help: "Requests handled by route handlers, by route group and status class.",
      labelNames: ["route_group", "status_class"] as const,
    }),
    httpDuration: histogram(registry, {
      name: "dayboard_http_request_duration_seconds",
      help: "Route handler duration by route group.",
      labelNames: ["route_group"] as const,
      buckets: SECONDS,
    }),
    aiCalls: counter(registry, {
      name: "dayboard_ai_calls_total",
      help: "AI provider calls by feature and how they ended.",
      labelNames: ["feature", "status"] as const,
    }),
    aiTokens: counter(registry, {
      name: "dayboard_ai_tokens_total",
      help: "AI tokens by feature and direction (input or output).",
      labelNames: ["feature", "direction"] as const,
    }),
    aiDuration: histogram(registry, {
      name: "dayboard_ai_call_duration_seconds",
      help: "AI provider call latency by feature.",
      labelNames: ["feature"] as const,
      buckets: SECONDS,
    }),
    aiFallbacks: counter(registry, {
      name: "dayboard_ai_fallbacks_total",
      help: "Calls that used a fallback model (ADR 0004).",
      labelNames: ["feature"] as const,
    }),
    aiCostUsd: counter(registry, {
      name: "dayboard_ai_estimated_cost_usd_total",
      help: "Estimated AI cost in US dollars, from the dated price table.",
      labelNames: ["feature"] as const,
    }),
    storageOps: counter(registry, {
      name: "dayboard_storage_operations_total",
      help: "Object storage operations by direction (upload, download, delete) and outcome.",
      labelNames: ["direction", "outcome"] as const,
    }),
    rateLimited: counter(registry, {
      name: "dayboard_rate_limited_total",
      help: "Requests refused by an endpoint limiter.",
      labelNames: ["route_group"] as const,
    }),
    buildInfo: gauge(registry, {
      name: "dayboard_build_info",
      help: "Always 1. The labels say which build is running.",
      labelNames: ["version", "git_sha"] as const,
    }),
  };
}

type Holder = { __dayboardMetrics?: Metrics };

/** One registry per process, kept on `globalThis` so a dev reload does not register every metric twice. */
export function webMetrics(): Metrics {
  const holder = globalThis as Holder;
  if (!holder.__dayboardMetrics) {
    const registry = new Registry();
    collectDefaultMetrics({ register: registry });
    const metrics = createMetrics(registry);
    metrics.buildInfo.set(
      {
        version: process.env.APP_VERSION ?? "dev",
        git_sha: process.env.GIT_SHA ?? "unknown",
      },
      1,
    );
    holder.__dayboardMetrics = metrics;
  }
  return holder.__dayboardMetrics;
}

/** A fresh registry with the same metrics, for tests. */
export function createTestMetrics(): Metrics {
  return createMetrics(new Registry());
}
