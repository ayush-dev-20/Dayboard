import "server-only";
import { z } from "zod";
import { logger } from "@/lib/logger";
import { pruneSnapshots } from "@/db/mutations/note-snapshots";
import { pruneJobs, pruneSync } from "./maintenance";
import { findHandler, registerHandler } from "./registry";
import { ensureEmbeddingHandlers } from "@/lib/search/semantic/handlers";
import { ensureCalendarHandlers } from "@/lib/calendar/handlers";
import { ensureVoiceHandlers } from "@/lib/voice/handlers";
import { ensureReviewHandlers } from "@/lib/review/handlers";
import { ensureNotificationHandlers } from "@/lib/notifications/handlers";
import { ensureEventHandlers } from "@/modules/events/handlers";
import { ensureAutomationHandlers } from "@/modules/automations/handlers";
import { ensureAgentHandlers } from "@/modules/agents/handlers";
import { ensureAccountHandlers } from "@/modules/account/handlers";

// The job types this release ships (V2 feature 08 §5). Later features register theirs in their own modules.
// Each entry point calls `ensureBuiltinHandlers` once before it runs jobs.

let registered = false;

export function ensureBuiltinHandlers(): void {
  if (registered) return;
  registered = true;
  // The search index jobs (V2 feature 10) live in their own module.
  ensureEmbeddingHandlers();
  // The calendar sync jobs (V2 feature 12) live in their own module.
  ensureCalendarHandlers();
  // The voice capture jobs (V2 feature 13) live in their own module.
  ensureVoiceHandlers();
  // The weekly review jobs (V2 feature 15) live in their own module.
  ensureReviewHandlers();
  // The reminder and push delivery jobs (V2 feature 14) live in their own module.
  ensureNotificationHandlers();
  // The domain event dispatcher and its retention job (V3 feature 07) live in their own module.
  ensureEventHandlers();
  // Automation matching, runs and the schedule scan (V3 feature 08) live in their own module.
  ensureAutomationHandlers();
  // Agent runs, applying an approved plan and pruning old runs (V3 feature 09) live in their own module.
  ensureAgentHandlers();
  // The data export, account deletion and their cleanup (V3 feature 12) live in their own module.
  ensureAccountHandlers();
  if (!findHandler("system.ping")) {
    registerHandler({
      type: "system.ping",
      queue: "default",
      schema: z.object({ message: z.string().max(200).optional() }).strict(),
      run: async (ctx, payload) => {
        ctx.log("ping", { message: payload.message ?? null });
      },
    });
  }
  if (!findHandler("maintenance.prune_jobs")) {
    registerHandler({
      type: "maintenance.prune_jobs",
      queue: "default",
      schema: z.object({}).strict(),
      run: async (ctx) => {
        const removed = await pruneJobs();
        ctx.log("pruned finished jobs", removed);
      },
    });
  }
  if (!findHandler("maintenance.prune_sync")) {
    registerHandler({
      type: "maintenance.prune_sync",
      queue: "default",
      schema: z.object({}).strict(),
      run: async (ctx) => {
        const removed = await pruneSync();
        ctx.log("pruned sync log", removed);
        logger.info("sync log pruned", removed);
      },
    });
  }
  if (!findHandler("maintenance.prune_note_snapshots")) {
    registerHandler({
      type: "maintenance.prune_note_snapshots",
      queue: "default",
      schema: z.object({}).strict(),
      run: async (ctx) => {
        // Real-time collaboration (V3 feature 05): keep the newest snapshots of each note.
        const removed = await pruneSnapshots();
        ctx.log("pruned note snapshots", { removed });
      },
    });
  }
}
