import "server-only";
import { z } from "zod";
import { findHandler, registerHandler } from "@/lib/jobs/registry";
import { PermanentError } from "@/lib/jobs/types";
import { findConsumer, registerConsumer } from "@/modules/events/consumers";
import { MATCH_EVENT_TYPES, matchEvent } from "./match";
import { runAutomationRun } from "./runner";
import { expireApprovals, scanSchedules } from "./scan";
import { RUN_MAX_ATTEMPTS } from "./match";

// The consumer and the two jobs behind automations (V3 feature 08 §4), registered with the other built-in jobs.

export function ensureAutomationHandlers(): void {
  if (!findConsumer("automation.match")) {
    registerConsumer({
      name: "automation.match",
      types: MATCH_EVENT_TYPES,
      handle: async (event, ctx) => {
        const out = await matchEvent(event);
        if (out.runs + out.skipped > 0) ctx.log("automations matched", out);
      },
    });
  }
  if (!findHandler("automation.run")) {
    registerHandler({
      type: "automation.run",
      queue: "default",
      schema: z.object({ runId: z.uuid() }).strict(),
      timeoutMs: 60_000,
      run: async (ctx, payload) => {
        if (!ctx.userId) throw new PermanentError("An automation run needs an owner.");
        await runAutomationRun(payload.runId, {
          attempt: ctx.attempt,
          maxAttempts: RUN_MAX_ATTEMPTS,
        });
      },
    });
  }
  if (!findHandler("automation.scan")) {
    registerHandler({
      type: "automation.scan",
      queue: "default",
      schema: z.object({}).strict(),
      timeoutMs: 40_000,
      run: async (ctx) => {
        const now = new Date();
        const schedules = await scanSchedules(now);
        const expired = await expireApprovals(now);
        if (schedules.fired + schedules.missed + expired > 0) {
          ctx.log("automations scanned", { ...schedules, expired });
        }
      },
    });
  }
}
