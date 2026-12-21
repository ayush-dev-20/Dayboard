import { handle } from "@/lib/api-route";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { renderMetrics } from "@/lib/observability/db-metrics";
import { webMetrics } from "@/lib/observability/metrics";
import { clientKey, createLimiter } from "@/lib/observability/rate-limit";
import { bearer, matchesSecret } from "@/lib/observability/secrets";

export const dynamic = "force-dynamic";

// A scrape every 15 seconds is normal; this only stops a loop of guesses.
const limiter = createLimiter({ max: 60, windowMs: 60_000 });

// Prometheus text (V3 feature 13 §3). Off unless METRICS_TOKEN is set: then the endpoint does not exist for anyone.
// With it, the caller sends `Authorization: Bearer <token>`. The previous token is accepted during a rotation.
export async function GET(request: Request) {
  return handle("metrics.scrape", async () => {
    if (!env.METRICS_TOKEN) throw new AppError("NOT_FOUND");
    const hit = limiter.hit(clientKey(request.headers));
    if (!hit.ok) {
      webMetrics().rateLimited.inc({ route_group: "metrics" });
      throw new AppError("RATE_LIMITED", undefined, { retryAfterSeconds: hit.retryAfterSeconds });
    }
    if (
      !matchesSecret(
        bearer(request.headers.get("authorization")),
        env.METRICS_TOKEN,
        env.METRICS_TOKEN_PREVIOUS,
      )
    ) {
      throw new AppError("UNAUTHENTICATED", "Not allowed.");
    }
    const { body, contentType } = await renderMetrics();
    return new Response(body, {
      headers: { "Content-Type": contentType, "Cache-Control": "no-store" },
    });
  });
}
