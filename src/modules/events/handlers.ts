import "server-only";
import { z } from "zod";
import { findHandler, registerHandler } from "@/lib/jobs/registry";
import { dispatchAll } from "./dispatch";
import { deliverDue } from "./deliver";
import { pruneEvents } from "./prune";

// The two jobs behind the event log (V3 feature 07 §5 and §7), registered with the other built-in jobs. `events.process` is on
// a 15 second schedule (migration 0030): it fans new events out to consumers and runs the deliveries that are due. With no
// consumer registered it only moves the cursor, so it costs one small query.

const DELIVERY_BUDGET_MS = 20_000;

export function ensureEventHandlers(): void {
  if (!findHandler("events.process")) {
    registerHandler({
      type: "events.process",
      queue: "default",
      schema: z.object({}).strict(),
      timeoutMs: 40_000,
      run: async (ctx) => {
        const fanned = await dispatchAll();
        const delivered = await deliverDue(Date.now() + DELIVERY_BUDGET_MS);
        if (
          fanned.events > 0 ||
          delivered.done + delivered.failed + delivered.dead + delivered.skipped > 0
        ) {
          ctx.log("events processed", { ...fanned, ...delivered });
        }
      },
    });
  }
  if (!findHandler("events.prune")) {
    registerHandler({
      type: "events.prune",
      queue: "default",
      schema: z.object({}).strict(),
      run: async (ctx) => {
        ctx.log("events pruned", await pruneEvents());
      },
    });
  }
}
