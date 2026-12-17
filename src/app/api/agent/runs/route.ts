import { after } from "next/server";
import { aiRoute, jsonOk, openGate } from "@/lib/ai/gate";
import { logger } from "@/lib/logger";
import { startRunSchema } from "@/lib/validations/agents";
import { RUN_MAX_ATTEMPTS, runAgentRun } from "@/modules/agents/runner";
import { startRun } from "@/modules/agents/service";

export const dynamic = "force-dynamic";
// A run may use its whole time limit (AGENT_RUN_TIMEOUT_SECONDS) after the answer is sent.
export const maxDuration = 300;

// Start a run (V3 feature 09 §3.1). The run is recorded and queued, then started at once with `after()`: on a host with a worker the
// worker may take it instead (the first to claim it runs it), and where only a slow cron calls the job tick this is what makes the
// run start now (docs/decisions/0022). Anything left unfinished is picked up by the job.
export async function POST(request: Request) {
  return aiRoute(async () => {
    const { ctx, input } = await openGate(request, "AGENT_RUN", startRunSchema);
    const { id } = await startRun(ctx.user.id, input);
    const inline = async () => {
      try {
        await runAgentRun(id, { attempt: 1, maxAttempts: RUN_MAX_ATTEMPTS });
      } catch (error) {
        // The queued job retries it. Nothing private is logged.
        logger.warn("an agent run failed to start inline", { error });
      }
    };
    try {
      after(inline);
    } catch {
      // No request to hang it on (a test calling the handler directly): just start it.
      void inline();
    }
    return jsonOk({ id });
  });
}
