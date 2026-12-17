import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import type { Executor } from "@/db/executor";
import { agentRuns, agentSteps } from "@/db/schema";
import type { StepSummary } from "./labels";
import { sanitizeSummary } from "./summary";

// Step rows (V3 feature 09 §4). A step is written when it starts and finished when it ends, so the timeline can show what is in
// progress, and a worker that dies leaves an honest record. The summary goes through the allow-list on the way in.

/** The next free position in a run's timeline. One statement, so two writers never take the same number. */
export async function nextStepIdx(runId: string, executor: Executor = db): Promise<number> {
  const [row] = await executor
    .update(agentRuns)
    .set({ stepCount: sql`${agentRuns.stepCount} + 1` })
    .where(eq(agentRuns.id, runId))
    .returning({ idx: agentRuns.stepCount });
  return (row?.idx ?? 1) - 1;
}

export type StartedStep = { runId: string; idx: number };

export async function startStep(
  runId: string,
  kind: "TOOL" | "STAGE" | "APPLY" | "NOTE",
  toolName: string | null,
): Promise<StartedStep> {
  const idx = await nextStepIdx(runId);
  await db.insert(agentSteps).values({ runId, idx, kind, toolName, status: "OK" });
  return { runId, idx };
}

export async function finishStep(
  step: StartedStep,
  result: { status: "OK" | "FAILED" | "SKIPPED"; summary?: StepSummary; errorCode?: string },
): Promise<void> {
  await db
    .update(agentSteps)
    .set({
      status: result.status,
      summary: sanitizeSummary(result.summary ?? {}),
      errorCode: result.errorCode ?? null,
      endedAt: new Date(),
    })
    .where(and(eq(agentSteps.runId, step.runId), eq(agentSteps.idx, step.idx)));
}

/** A whole step in one go, for work with no "in progress" moment (applying, the closing note, an MCP call). */
export async function recordStep(
  runId: string,
  step: {
    kind: "TOOL" | "STAGE" | "APPLY" | "NOTE";
    toolName: string | null;
    status: "OK" | "FAILED" | "SKIPPED";
    summary?: StepSummary;
    errorCode?: string;
  },
): Promise<void> {
  const idx = await nextStepIdx(runId);
  const now = new Date();
  await db.insert(agentSteps).values({
    runId,
    idx,
    kind: step.kind,
    toolName: step.toolName,
    status: step.status,
    summary: sanitizeSummary(step.summary ?? {}),
    errorCode: step.errorCode ?? null,
    startedAt: now,
    endedAt: now,
  });
}
