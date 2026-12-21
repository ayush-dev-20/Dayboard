import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { handle } from "@/lib/api-route";
import { ensureBuiltinHandlers } from "@/lib/jobs/builtin";
import { matchesSecret } from "@/lib/observability/secrets";
import { createLimiter, clientKey } from "@/lib/observability/rate-limit";
import { webMetrics } from "@/lib/observability/metrics";
import { runTick } from "@/lib/jobs/maintenance";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Work for this long at most, below the function's time limit. */
const BUDGET_MS = 25_000;

// A tick every minute is plenty (the cron fires every few minutes at most); this only stops a flood of guesses.
const limiter = createLimiter({ max: 30, windowMs: 60_000 });

// Tick mode (docs/decisions/0009): an external scheduler calls this with the shared secret. It has no session,
// no cookies, and nothing to read from the request except the header.
export async function POST(request: Request) {
  return handle("jobs.tick", async () => {
    const expected = env.JOBS_TICK_SECRET;
    // Not configured: the endpoint does not exist for anyone.
    if (!expected) throw new AppError("NOT_FOUND");

    const hit = limiter.hit(clientKey(request.headers));
    if (!hit.ok) {
      webMetrics().rateLimited.inc({ route_group: "jobs" });
      throw new AppError("RATE_LIMITED", undefined, { retryAfterSeconds: hit.retryAfterSeconds });
    }

    const header = request.headers.get("authorization") ?? "";
    const given = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
    if (!matchesSecret(given, expected, env.JOBS_TICK_SECRET_PREVIOUS)) {
      throw new AppError("UNAUTHENTICATED", "Not allowed.");
    }

    ensureBuiltinHandlers();
    const result = await runTick({ budgetMs: BUDGET_MS });
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  });
}
