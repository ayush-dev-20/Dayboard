import { SpanStatusCode, trace } from "@opentelemetry/api";
import { currentEventContext } from "@/modules/events/context";

// Spans for the work the framework does not see by itself (V3 feature 13 §3): a Server Action, a Route Handler, a job run,
// an agent tool call. `@opentelemetry/api` does nothing until a tracer provider is registered (see `instrumentation.ts`),
// so with tracing off these calls cost almost nothing and export nothing.
//
// Attributes are the correlation id, a kind and a name from a fixed set. Never text from a person.

const tracer = trace.getTracer("dayboard");

export async function withSpan<T>(
  name: string,
  attributes: Record<string, string | number | boolean>,
  work: () => Promise<T>,
): Promise<T> {
  return tracer.startActiveSpan(name, async (span) => {
    const correlationId = currentEventContext()?.correlationId;
    if (correlationId) span.setAttribute("dayboard.correlation_id", correlationId);
    for (const [key, value] of Object.entries(attributes))
      span.setAttribute(`dayboard.${key}`, value);
    try {
      return await work();
    } catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      // The error's class only: a message may carry text a person typed.
      span.setAttribute("dayboard.error", error instanceof Error ? error.name : "unknown");
      throw error;
    } finally {
      span.end();
    }
  });
}

export type TracingConfig = { enabled: boolean; ratio: number };

/**
 * Tracing is on only when an OTLP endpoint is configured. The sample rate is 1% in production and 100% elsewhere
 * (`OTEL_TRACES_SAMPLER_ARG` overrides, clamped to 0..1).
 */
export function tracingConfig(env: Record<string, string | undefined>): TracingConfig {
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT || env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
  const fallback = env.NODE_ENV === "production" ? 0.01 : 1;
  const given = env.OTEL_TRACES_SAMPLER_ARG ? Number(env.OTEL_TRACES_SAMPLER_ARG) : NaN;
  const ratio = Number.isFinite(given) ? Math.min(1, Math.max(0, given)) : fallback;
  return { enabled: Boolean(endpoint), ratio };
}
