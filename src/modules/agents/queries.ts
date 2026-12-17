import "server-only";
import { and, asc, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import { describeItems, hrefFor, type ItemType } from "@/db/queries/assistant";
import { memoryItems } from "@/db/schema/memory";
import {
  agentPlans,
  agentRuns,
  agentSteps,
  approvalRequests,
  mcpTokens,
  notes,
  projects,
  tasks,
} from "@/db/schema";
import { stepLabel, stepProgressLabel, type StepSummary } from "./labels";
import { isOperationTool, type OperationInput } from "./operations";
import { sanitizeSummary } from "./summary";

// What the screens read (V3 feature 09 §6). Item titles are loaded fresh, owner-scoped, when a screen asks: a step stores ids and
// counts only, so a title that changed or an item that was deleted is shown as it is now.

export type RunStatus =
  "PLANNING" | "RUNNING" | "WAITING_APPROVAL" | "COMPLETED" | "FAILED" | "CANCELLED";

export type StepView = {
  idx: number;
  kind: string;
  toolName: string | null;
  status: string;
  inProgress: boolean;
  label: string;
  /** What it looked at, with titles and links loaded now. */
  looked: { type: string; id: string; title: string; href: string; label?: string }[];
  /** Memories the step used that are still kept (V3 feature 10); ids only, linked to the Memory page. */
  memoryIds: string[];
  summary: StepSummary;
};

export type PlanRow = {
  id: string;
  tool: string;
  /** One sentence, titles included, for the owner only. */
  label: string;
  /** For example "Due 2026-12-18 → 2026-12-19". */
  detail: string | null;
  /** What the person may edit on this row. */
  editable: { title: string | null; dueDate: string | null | undefined };
};

export type PlanView = {
  id: string;
  approvalId: string | null;
  status: string;
  risk: string;
  summary: string;
  autoApproved: boolean;
  approvalStatus: string | null;
  expiresAt: string | null;
  rows: PlanRow[];
};

export type RunView = {
  id: string;
  goal: string;
  status: RunStatus;
  errorCode: string | null;
  answer: string | null;
  origin: string;
  clientLabel: string | null;
  createdAt: string;
  endedAt: string | null;
  stepCount: number;
  cancelRequested: boolean;
};

export type RunSnapshot = {
  run: RunView;
  steps: StepView[];
  plans: PlanView[];
  /** True once nothing more will change without the person (so the page stops polling). */
  settled: boolean;
};

const clientLabel = (client: string | null, tokenName: string | null) =>
  client || tokenName
    ? `From ${client ?? "an AI tool"}${tokenName ? ` · ${tokenName}` : ""}`
    : null;

async function runRow(userId: string, runId: string) {
  const [row] = await db
    .select({ run: agentRuns, tokenName: mcpTokens.name })
    .from(agentRuns)
    .leftJoin(mcpTokens, eq(mcpTokens.id, agentRuns.tokenId))
    .where(and(eq(agentRuns.id, runId), eq(agentRuns.userId, userId)))
    .limit(1);
  return row ?? null;
}

const toRunView = (r: typeof agentRuns.$inferSelect, tokenName: string | null): RunView => ({
  id: r.id,
  goal: r.goal,
  status: r.status as RunStatus,
  errorCode: r.errorCode,
  answer: r.answer,
  origin: r.origin,
  clientLabel: r.origin === "MCP" ? clientLabel(r.clientName, tokenName) : null,
  createdAt: r.createdAt.toISOString(),
  endedAt: r.endedAt?.toISOString() ?? null,
  stepCount: r.stepCount,
  cancelRequested: r.cancelRequestedAt !== null,
});

export async function listRuns(userId: string, limit = 20): Promise<RunView[]> {
  const rows = await db
    .select({ run: agentRuns, tokenName: mcpTokens.name })
    .from(agentRuns)
    .leftJoin(mcpTokens, eq(mcpTokens.id, agentRuns.tokenId))
    .where(eq(agentRuns.userId, userId))
    .orderBy(desc(agentRuns.createdAt))
    .limit(limit);
  return rows.map((r) => toRunView(r.run, r.tokenName));
}

/** The run, the steps after `after`, and its plans. Null when it is not the person's (the same as a missing one). */
export async function getRunSnapshot(
  userId: string,
  runId: string,
  after = -1,
): Promise<RunSnapshot | null> {
  const found = await runRow(userId, runId);
  if (!found) return null;
  const [stepRows, planRows] = await Promise.all([
    db
      .select()
      .from(agentSteps)
      .where(and(eq(agentSteps.runId, runId), gt(agentSteps.idx, after)))
      .orderBy(asc(agentSteps.idx))
      .limit(200),
    db
      .select({ plan: agentPlans, approval: approvalRequests })
      .from(agentPlans)
      .leftJoin(approvalRequests, eq(approvalRequests.id, agentPlans.approvalId))
      .where(and(eq(agentPlans.runId, runId), eq(agentPlans.userId, userId)))
      .orderBy(asc(agentPlans.createdAt)),
  ]);

  // Titles for what steps looked at, loaded fresh with the owner's scope.
  const refs = stepRows.flatMap((s) => sanitizeSummary(s.summary).refs ?? []);
  const known = refs.filter(
    (r): r is typeof r & { type: ItemType } =>
      r.type === "note" || r.type === "task" || r.type === "project",
  );
  const described = known.length
    ? await describeItems(
        userId,
        known.map((r) => ({ type: r.type, id: r.id })),
      )
    : [];
  const titleOf = new Map(described.map((d) => [`${d.type}:${d.id}`, d.title]));
  const memoryRefs = refs.filter((r) => r.type === "memory").map((r) => r.id);
  const keptMemories = new Set(
    memoryRefs.length
      ? (
          await db
            .select({ id: memoryItems.id })
            .from(memoryItems)
            .where(and(eq(memoryItems.userId, userId), inArray(memoryItems.id, memoryRefs)))
        ).map((r) => r.id)
      : [],
  );

  const steps: StepView[] = stepRows.map((s) => {
    const summary = sanitizeSummary(s.summary);
    const inProgress = s.endedAt === null;
    const looked = (summary.refs ?? []).flatMap((r) => {
      const title = titleOf.get(`${r.type}:${r.id}`);
      return title !== undefined && (r.type === "note" || r.type === "task" || r.type === "project")
        ? [
            {
              type: r.type,
              id: r.id,
              title: title || "Untitled",
              href: hrefFor(r.type, r.id),
              label: r.label,
            },
          ]
        : [];
    });
    return {
      idx: s.idx,
      kind: s.kind,
      toolName: s.toolName,
      status: s.status,
      inProgress,
      label: inProgress
        ? stepProgressLabel(s.toolName, s.kind)
        : stepLabel({ kind: s.kind, toolName: s.toolName, status: s.status, summary }),
      looked,
      memoryIds: (summary.refs ?? [])
        .filter((r) => r.type === "memory" && keptMemories.has(r.id))
        .map((r) => r.id),
      summary,
    };
  });

  const plans: PlanView[] = [];
  for (const { plan, approval } of planRows) plans.push(await toPlanView(userId, plan, approval));

  const run = toRunView(found.run, found.tokenName);
  const terminal = ["COMPLETED", "FAILED", "CANCELLED"].includes(run.status);
  const applying = plans.some((p) => p.status === "APPLYING");
  return {
    run,
    steps,
    plans,
    settled: (terminal || run.status === "WAITING_APPROVAL") && !applying,
  };
}

async function toPlanView(
  userId: string,
  plan: typeof agentPlans.$inferSelect,
  approval: typeof approvalRequests.$inferSelect | null,
): Promise<PlanView> {
  return {
    id: plan.id,
    approvalId: plan.approvalId,
    status: plan.status,
    risk: approval?.riskClass ?? "LOCAL_REVERSIBLE",
    summary: approval?.summary ?? "",
    autoApproved: plan.autoApproved,
    approvalStatus: approval?.status ?? null,
    expiresAt: approval?.expiresAt.toISOString() ?? null,
    rows: await describeOperations(userId, plan.operations),
  };
}

/** The plans behind approvals the Approvals tab lists, with where they came from. Keyed by approval id. */
export async function planViewsFor(
  userId: string,
  approvalIds: string[],
): Promise<
  Record<
    string,
    { runId: string; goal: string; origin: string; clientLabel: string | null; plan: PlanView }
  >
> {
  if (approvalIds.length === 0) return {};
  const rows = await db
    .select({
      plan: agentPlans,
      approval: approvalRequests,
      run: agentRuns,
      tokenName: mcpTokens.name,
    })
    .from(agentPlans)
    .innerJoin(approvalRequests, eq(approvalRequests.id, agentPlans.approvalId))
    .innerJoin(agentRuns, eq(agentRuns.id, agentPlans.runId))
    .leftJoin(mcpTokens, eq(mcpTokens.id, agentRuns.tokenId))
    .where(and(eq(agentPlans.userId, userId), inArray(agentPlans.approvalId, approvalIds)));
  const out: Record<
    string,
    { runId: string; goal: string; origin: string; clientLabel: string | null; plan: PlanView }
  > = {};
  for (const r of rows) {
    out[r.approval.id] = {
      runId: r.run.id,
      goal: r.run.goal,
      origin: r.run.origin,
      clientLabel: r.run.origin === "MCP" ? clientLabel(r.run.clientName, r.tokenName) : null,
      plan: await toPlanView(userId, r.plan, r.approval),
    };
  }
  return out;
}

// ---- the rows of a plan ---------------------------------------------------------------------------------------------------

const quote = (s: string) => `“${s || "Untitled"}”`;

/** Each operation as a sentence, with the titles it names loaded now. */
export async function describeOperations(
  userId: string,
  operations: { id: string; tool: string; input: Record<string, unknown> }[],
): Promise<PlanRow[]> {
  const taskIds = new Set<string>();
  const noteIds = new Set<string>();
  const projectIds = new Set<string>();
  for (const op of operations) {
    // Validated when staged; read here only to find which rows to look up.
    const i = op.input as {
      projectId?: string;
      linkTaskId?: string;
      linkNoteId?: string;
      taskId: string;
      noteId: string;
      type?: string;
      id: string;
      targetType?: string;
      targetId: string;
      set?: { projectId?: string };
    };
    if (op.tool === "createNote") {
      if (i.projectId) projectIds.add(i.projectId);
      if (i.linkTaskId) taskIds.add(i.linkTaskId);
    } else if (op.tool === "createTask") {
      if (i.projectId) projectIds.add(i.projectId);
      if (i.linkNoteId) noteIds.add(i.linkNoteId);
    } else if (op.tool === "updateTask") {
      taskIds.add(i.taskId);
      if (i.set?.projectId) projectIds.add(i.set.projectId);
    } else if (op.tool === "linkNoteToTask") {
      taskIds.add(i.taskId);
      noteIds.add(i.noteId);
    } else if (op.tool === "archiveItem") {
      (i.type === "task" ? taskIds : noteIds).add(i.id);
    } else if (op.tool === "createComment") {
      (i.targetType === "TASK" ? taskIds : noteIds).add(i.targetId);
    }
  }
  const [taskRows, noteRows, projectRows] = await Promise.all([
    taskIds.size
      ? db
          .select({ id: tasks.id, title: tasks.title, dueDate: tasks.dueDate })
          .from(tasks)
          .where(and(eq(tasks.userId, userId), inArray(tasks.id, [...taskIds])))
      : [],
    noteIds.size
      ? db
          .select({ id: notes.id, title: notes.title })
          .from(notes)
          .where(and(eq(notes.userId, userId), inArray(notes.id, [...noteIds])))
      : [],
    projectIds.size
      ? db
          .select({ id: projects.id, title: projects.name })
          .from(projects)
          .where(
            and(
              eq(projects.userId, userId),
              inArray(projects.id, [...projectIds]),
              isNull(projects.deletedAt),
            ),
          )
      : [],
  ]);
  const task = new Map(taskRows.map((r) => [r.id, r]));
  const note = new Map(noteRows.map((r) => [r.id, r.title]));
  const project = new Map(projectRows.map((r) => [r.id, r.title]));
  const missing = "an item that is no longer available";

  return operations.map((op): PlanRow => {
    const empty = { title: null, dueDate: undefined as string | null | undefined };
    if (!isOperationTool(op.tool)) {
      return {
        id: op.id,
        tool: op.tool,
        label: "An unknown change",
        detail: null,
        editable: empty,
      };
    }
    switch (op.tool) {
      case "createNote": {
        const i = op.input as OperationInput["createNote"];
        const where = i.projectId ? ` in ${quote(project.get(i.projectId) ?? "a project")}` : "";
        return {
          id: op.id,
          tool: op.tool,
          label: `Create note ${quote(i.title)}${where}`,
          detail: i.text ? `${i.text.length.toLocaleString("en-US")} characters of text` : null,
          editable: { title: i.title, dueDate: undefined },
        };
      }
      case "createTask": {
        const i = op.input as OperationInput["createTask"];
        const bits = [
          i.dueDate ? `Due ${i.dueDate}` : null,
          i.priority && i.priority !== "NONE" ? `Priority ${i.priority.toLowerCase()}` : null,
          i.projectId ? `Project ${quote(project.get(i.projectId) ?? "a project")}` : null,
          i.linkNoteId ? `Linked to ${quote(note.get(i.linkNoteId) ?? "a note")}` : null,
        ].filter(Boolean);
        return {
          id: op.id,
          tool: op.tool,
          label: `Create task ${quote(i.title)}`,
          detail: bits.join(" · ") || null,
          editable: { title: i.title, dueDate: i.dueDate ?? null },
        };
      }
      case "updateTask": {
        const i = op.input as OperationInput["updateTask"];
        const current = task.get(i.taskId);
        const bits = [
          i.set.dueDate !== undefined
            ? `Due ${current?.dueDate ?? "none"} → ${i.set.dueDate ?? "none"}`
            : null,
          i.set.status ? `Status → ${i.set.status.toLowerCase().replace("_", " ")}` : null,
          i.set.priority ? `Priority → ${i.set.priority.toLowerCase()}` : null,
          i.set.projectId !== undefined
            ? `Project → ${i.set.projectId ? quote(project.get(i.set.projectId) ?? "a project") : "none"}`
            : null,
        ].filter(Boolean);
        return {
          id: op.id,
          tool: op.tool,
          label: `Change task ${quote(current?.title ?? missing)}`,
          detail: bits.join(" · ") || null,
          editable: {
            title: null,
            dueDate: i.set.dueDate !== undefined ? i.set.dueDate : undefined,
          },
        };
      }
      case "linkNoteToTask": {
        const i = op.input as OperationInput["linkNoteToTask"];
        return {
          id: op.id,
          tool: op.tool,
          label: `Link note ${quote(note.get(i.noteId) ?? missing)} to task ${quote(task.get(i.taskId)?.title ?? missing)}`,
          detail: null,
          editable: empty,
        };
      }
      case "archiveItem": {
        const i = op.input as OperationInput["archiveItem"];
        const title = i.type === "task" ? task.get(i.id)?.title : note.get(i.id);
        return {
          id: op.id,
          tool: op.tool,
          label: `Archive ${i.type} ${quote(title ?? missing)}`,
          detail: "Archiving hides it; you can restore it",
          editable: empty,
        };
      }
      case "createComment": {
        const i = op.input as OperationInput["createComment"];
        const title = i.targetType === "TASK" ? task.get(i.targetId)?.title : note.get(i.targetId);
        return {
          id: op.id,
          tool: op.tool,
          label: `Comment on ${i.targetType === "TASK" ? "task" : "note"} ${quote(title ?? "an item you can comment on")}`,
          detail: i.body.length > 140 ? `${i.body.slice(0, 140)}…` : i.body,
          editable: empty,
        };
      }
    }
  });
}
