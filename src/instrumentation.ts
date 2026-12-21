import { tracingConfig } from "@/lib/observability/trace";

// Next.js calls this once when the server starts (V3 feature 13 §3, ADR 0024). Tracing is registered only when an OTLP
// endpoint is set in the environment; without one, no tracing code runs and nothing is exported. Sampling is 1% in
// production and everything elsewhere, so staging sees every request.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const config = tracingConfig(process.env);
  if (!config.enabled) return;
  process.env.OTEL_TRACES_SAMPLER_ARG = String(config.ratio);
  const { registerOTel } = await import("@vercel/otel");
  registerOTel({
    serviceName: process.env.OTEL_SERVICE_NAME || "dayboard-web",
    traceSampler: "parentbased_traceidratio",
  });
}
