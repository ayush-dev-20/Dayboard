import "server-only";
import { headers } from "next/headers";
import type { z } from "zod";
import { AppError, toErrorResponse } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { statusClass, webMetrics } from "@/lib/observability/metrics";
import { withSpan } from "@/lib/observability/trace";
import { correlationIdFrom, withEventContext } from "@/modules/events/context";

// The small shared part of the JSON route handlers (feature 09): read a body, check it with Zod,
// and turn any error into the app's one error shape. A route calls `handle` around its work.

export async function readJson<S extends z.ZodType>(
  request: Request,
  schema: S,
): Promise<z.infer<S>> {
  // A browser form cannot send this type cross-site without a preflight, so a forged page can't call us.
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    throw new AppError("VALIDATION_ERROR", "That request wasn't readable.");
  }
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new AppError("VALIDATION_ERROR", "That request wasn't readable.");
  }
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const fieldErrors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    fieldErrors[issue.path.map(String).join(".") || "_"] ??= issue.message;
  }
  throw new AppError("VALIDATION_ERROR", Object.values(fieldErrors)[0], { fieldErrors });
}

/**
 * Wraps a Route Handler's work (V3 feature 13 §2 and §3): opens the request's correlation context, so every log line and
 * event inside carries the id; turns any error into the app's one error shape; echoes the id in `x-request-id`; and counts
 * the request. `feature` is "group.name" (for example "jobs.tick"); the group is the metric label, so it stays a short list.
 */
export async function handle(feature: string, work: () => Promise<Response>): Promise<Response> {
  const started = performance.now();
  const requestId = (await headers().catch(() => null))?.get("x-request-id");
  const correlationId = correlationIdFrom(requestId);
  const group = feature.split(".")[0] ?? "other";

  let response: Response;
  try {
    response = await withEventContext(
      { correlationId, actorId: null, source: "USER", depth: 0, causationId: null },
      () => withSpan("route", { feature }, work),
    );
  } catch (error) {
    if (!(error instanceof AppError)) {
      logger.error(`${feature} failed`, { correlationId, error });
    }
    response = toErrorResponse(error, correlationId);
  }

  try {
    response.headers.set("x-request-id", correlationId);
  } catch {
    // A response that came straight from another fetch has read-only headers; the proxy already set the header on it.
  }
  const metrics = webMetrics();
  metrics.httpRequests.inc({ route_group: group, status_class: statusClass(response.status) });
  metrics.httpDuration.observe({ route_group: group }, (performance.now() - started) / 1000);
  return response;
}
