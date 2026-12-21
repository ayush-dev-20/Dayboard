import { checkReadiness } from "@/lib/observability/health";

export const dynamic = "force-dynamic";

// Readiness (V3 feature 13 §3): 200 when every dependency this deployment needs is reachable, 503 otherwise. The body is
// check names and booleans, so it is safe to leave open to the load balancer and to monitoring.
export async function GET() {
  const result = await checkReadiness();
  return Response.json(
    { status: result.ok ? "ready" : "not_ready", checks: result.checks },
    { status: result.ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
