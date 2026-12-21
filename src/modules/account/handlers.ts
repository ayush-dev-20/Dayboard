import "server-only";
import { z } from "zod";
import { findHandler, registerHandler } from "@/lib/jobs/registry";
import { PermanentError } from "@/lib/jobs/types";
import { runDueDeletions } from "./deletion";
import { pruneExports, runExport } from "./export";
import { pruneSecurityEvents } from "./security";

// The jobs behind the account center (V3 feature 12), registered with the other built-in jobs.

export function ensureAccountHandlers(): void {
  if (!findHandler("account.export")) {
    registerHandler({
      type: "account.export",
      queue: "default",
      schema: z.object({ exportId: z.uuid() }).strict(),
      timeoutMs: 10 * 60_000,
      run: async (ctx, payload) => {
        if (!ctx.userId) throw new PermanentError("An export belongs to a person.");
        await runExport(ctx.userId, payload.exportId);
      },
    });
  }
  if (!findHandler("account.delete")) {
    registerHandler({
      type: "account.delete",
      queue: "default",
      schema: z.object({}).strict(),
      timeoutMs: 10 * 60_000,
      run: async (ctx) => {
        const result = await runDueDeletions();
        ctx.log("account deletions", result);
        // Retried, so an account whose files couldn't be removed is finished later.
        if (result.failed > 0) throw new Error("Some accounts could not be deleted yet.");
      },
    });
  }
  if (!findHandler("account.prune")) {
    registerHandler({
      type: "account.prune",
      queue: "default",
      schema: z.object({}).strict(),
      run: async (ctx) => {
        ctx.log("pruned account data", {
          exports: await pruneExports(),
          events: await pruneSecurityEvents(),
        });
      },
    });
  }
}
