import { Registry, collectDefaultMetrics } from "@prometheus-io/client";
import { counter, gauge, histogram } from "@/lib/observability/metrics";

// The collaboration service's own metrics (V3 feature 13 §3). The service is a separate process, so the web app cannot
// see these; the service serves them itself on `/metrics`, behind the same bearer token. Labels come from the shared
// allow-list: nothing here names a person, a note or any text.

export function createCollabMetrics() {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  return {
    registry,
    connections: gauge(registry, {
      name: "dayboard_collab_connections",
      help: "Open editor connections right now.",
    }),
    documents: gauge(registry, {
      name: "dayboard_collab_documents",
      help: "Documents loaded in memory right now.",
    }),
    connects: counter(registry, {
      name: "dayboard_collab_connects_total",
      help: "Connection attempts by outcome (ok, denied, full).",
      labelNames: ["outcome"] as const,
    }),
    updates: counter(registry, {
      name: "dayboard_collab_updates_total",
      help: "Document changes received from editors.",
    }),
    rejected: counter(registry, {
      name: "dayboard_collab_rejected_updates_total",
      help: "Updates or connections refused, by reason (too_fast, too_large).",
      labelNames: ["reason"] as const,
    }),
    projectionLag: histogram(registry, {
      name: "dayboard_collab_projection_lag_seconds",
      help: "Time from the first unsaved change to the note being updated in the database.",
      labelNames: [] as const,
      buckets: [0.5, 1, 2, 5, 10, 30, 60, 120],
    }),
    storeErrors: counter(registry, {
      name: "dayboard_collab_store_errors_total",
      help: "Failed attempts to save a document to the database.",
    }),
    oldestUnsavedSeconds: gauge(registry, {
      name: "dayboard_collab_oldest_unsaved_seconds",
      help: "Age of the oldest change not yet saved. Alerts fire when this stays high.",
    }),
  };
}

export type CollabMetrics = ReturnType<typeof createCollabMetrics>;
