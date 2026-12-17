import "server-only";
import { z } from "zod";
import { findHandler, registerHandler } from "@/lib/jobs/registry";
import { PermanentError } from "@/lib/jobs/types";
import { env } from "@/lib/env";
import { applyApprovedPlan } from "./apply";
import { RUN_MAX_ATTEMPTS, runAgentRun } from "./runner";
import { pruneRuns } from "./service";

// The jobs behind the agent runtime (V3 feature 09), registered with the other built-in jobs.

export function ensureAgentHandlers(): void {
  if (!findHandler("agent.run")) {
    registerHandler({
      type: "agent.run",
      queue: "ai",
      schema: z.object({ runId: z.uuid() }).strict(),
      // A run may use its whole time limit; the job gets a little longer.
      timeoutMs: (env.AGENT_RUN_TIMEOUT_SECONDS + 45) * 1000,
      run: async (ctx, payload) => {
        if (!ctx.userId) throw new PermanentError("An agent run needs an owner.");
        await runAgentRun(payload.runId, {
          attempt: ctx.attempt,
          maxAttempts: RUN_MAX_ATTEMPTS,
          signal: ctx.signal,
        });
      },
    });
  }
  if (!findHandler("agent.apply")) {
    registerHandler({
      type: "agent.apply",
      queue: "default",
      schema: z.object({ approvalId: z.uuid() }).strict(),
      timeoutMs: 90_000,
      run: async (ctx, payload) => {
        if (!ctx.userId) throw new PermanentError("A plan belongs to a person.");
        try {
          const out = await applyApprovedPlan(ctx.userId, payload.approvalId);
          if (!out.already)
            ctx.log("agent plan applied", { applied: out.applied, failed: out.failed });
        } catch (error) {
          // A plan that cannot be applied (changed, expired, not approved) will not become appliable by trying again.
          if (
            error instanceof Error &&
            "code" in error &&
            (error as { code: string }).code === "VALIDATION_ERROR"
          ) {
            throw new PermanentError(error.message);
          }
          throw error;
        }
      },
    });
  }
  if (!findHandler("agent.prune")) {
    registerHandler({
      type: "agent.prune",
      queue: "default",
      schema: z.object({}).strict(),
      timeoutMs: 40_000,
      run: async (ctx) => {
        const removed = await pruneRuns();
        if (removed > 0) ctx.log("agent runs pruned", { removed });
      },
    });
  }
}
