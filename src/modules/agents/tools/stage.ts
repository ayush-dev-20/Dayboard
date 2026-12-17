import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { buildProposal } from "@/db/queries/assistant";
import { notes, projects, tasks } from "@/db/schema";
import { inScope } from "@/lib/ai/assistant/scope";
import { withinScope } from "@/lib/ai/assistant/tools";
import { AppError } from "@/lib/errors";
import { requireAccess } from "@/modules/permissions/access";
import {
  createRowSchema,
  linkRowSchema,
  updateRowSchema,
  type ProposalBody,
} from "@/lib/validations/assistant";
import { operationSchemas } from "../operations";
import { has, type AgentTool, type ToolOutcome } from "./types";

// The agent's stage tools (V3 feature 09 §2 and §3.3). A stage tool checks what the model asked for (Zod, the owner's ownership,
// and for comments the person's access) and returns operations. It writes nothing: the plan waits for the person's approval,
// and only the apply code, behind a hash-checked approval, changes anything. Nothing here imports a mutation.

const STAGED = (n: number) =>
  `Staged ${n} ${n === 1 ? "change" : "changes"} for the person to review. Nothing has been changed and nothing will be until they approve. Say in one short sentence what you staged, and do not say it was done.`;
const REFUSED = (why: string) => `That was not staged: ${why}`;
const OUTSIDE = "it reaches outside the items the person pointed you at.";

function staged(operations: { tool: string; input: unknown }[]): ToolOutcome {
  return { text: STAGED(operations.length), operations };
}

/** Runs a check that throws `AppError`; the model is told in plain words and nothing is staged. */
async function guarded(run: () => Promise<ToolOutcome>): Promise<ToolOutcome> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AppError) {
      return {
        text: REFUSED(
          error.code === "VALIDATION_ERROR" || error.code === "NOT_FOUND"
            ? "one of the ids is not one of the person's items. Use only ids you were given."
            : "the person is not allowed to do that.",
        ),
      };
    }
    throw error;
  }
}

async function ownedIds(
  userId: string,
  table: typeof tasks | typeof notes | typeof projects,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: table.id })
    .from(table as typeof tasks)
    .where(
      and(
        inArray(table.id, ids),
        // Every one of these tables has `user_id` and `deleted_at`.
        eq((table as typeof tasks).userId, userId),
        isNull((table as typeof tasks).deletedAt),
      ),
    );
  return new Set(rows.map((r) => r.id));
}

const summarize = (_input: unknown, outcome: ToolOutcome) => {
  const tools: Record<string, number> = {};
  for (const op of outcome.operations ?? []) tools[op.tool] = (tools[op.tool] ?? 0) + 1;
  return { operations: outcome.operations?.length ?? 0, tools };
};

const MAX_ROWS = 15;

const stageCreateNote: AgentTool<z.infer<typeof operationSchemas.createNote>> = {
  name: "stageCreateNote",
  description:
    "Stage a new note for the person to review. title is required; text is the body as plain paragraphs. projectId and linkTaskId are optional ids you were given. This does NOT create anything: the person decides.",
  inputSchema: operationSchemas.createNote,
  scope: "notes:stage",
  risk: "LOCAL_REVERSIBLE",
  approval: "USER_SETTING",
  auditEvent: "agent.note.created",
  kind: "stage",
  produces: ["createNote"],
  summarize,
  execute: (ctx, input) =>
    guarded(async () => {
      if (input.projectId && !inScope(ctx.scope, "project", input.projectId)) {
        return { text: REFUSED(OUTSIDE) };
      }
      if (input.linkTaskId && !inScope(ctx.scope, "task", input.linkTaskId)) {
        return { text: REFUSED(OUTSIDE) };
      }
      if (input.projectId && !(await ownedIds(ctx.userId, projects, [input.projectId])).size) {
        throw new AppError("NOT_FOUND");
      }
      if (input.linkTaskId && !(await ownedIds(ctx.userId, tasks, [input.linkTaskId])).size) {
        throw new AppError("NOT_FOUND");
      }
      return staged([{ tool: "createNote", input }]);
    }),
};

const stageCreateTasks: AgentTool<{ items: z.infer<typeof createRowSchema>[] }> = {
  name: "stageCreateTasks",
  description:
    "Stage new tasks for the person to review: items [{title, dueDate?, priority?, projectId?, linkNoteId?}], at most 15. This does NOT create anything: the person decides.",
  inputSchema: z.object({ items: z.array(createRowSchema).min(1).max(MAX_ROWS) }),
  scope: "tasks:stage",
  risk: "LOCAL_REVERSIBLE",
  approval: "USER_SETTING",
  auditEvent: "agent.tasks.created",
  kind: "stage",
  produces: ["createTask"],
  summarize,
  execute: (ctx, input) =>
    guarded(async () => {
      const body: ProposalBody = { kind: "createTasks", items: input.items };
      if (ctx.scope && !withinScope(ctx.scope, body)) return { text: REFUSED(OUTSIDE) };
      await buildProposal(ctx.userId, body);
      return staged(input.items.map((item) => ({ tool: "createTask", input: item })));
    }),
};

const stageUpdateTasks: AgentTool<{ changes: z.infer<typeof updateRowSchema>[] }> = {
  name: "stageUpdateTasks",
  description:
    "Stage changes to existing tasks: changes [{taskId, set:{status?, priority?, dueDate?, projectId?}}], at most 15. This does NOT change anything: the person decides.",
  inputSchema: z.object({ changes: z.array(updateRowSchema).min(1).max(MAX_ROWS) }),
  scope: "tasks:stage",
  risk: "LOCAL_REVERSIBLE",
  approval: "USER_SETTING",
  auditEvent: "agent.tasks.updated",
  kind: "stage",
  produces: ["updateTask"],
  summarize,
  execute: (ctx, input) =>
    guarded(async () => {
      const body: ProposalBody = { kind: "updateTasks", changes: input.changes };
      if (ctx.scope && !withinScope(ctx.scope, body)) return { text: REFUSED(OUTSIDE) };
      await buildProposal(ctx.userId, body);
      return staged(input.changes.map((change) => ({ tool: "updateTask", input: change })));
    }),
};

const stageLinkNoteToTask: AgentTool<{ links: z.infer<typeof linkRowSchema>[] }> = {
  name: "stageLinkNoteToTask",
  description:
    "Stage links between notes and tasks: links [{taskId, noteId}], at most 15. This does NOT link anything: the person decides.",
  inputSchema: z.object({ links: z.array(linkRowSchema).min(1).max(MAX_ROWS) }),
  scope: "tasks:stage",
  risk: "LOCAL_REVERSIBLE",
  approval: "USER_SETTING",
  auditEvent: "agent.links.created",
  kind: "stage",
  produces: ["linkNoteToTask"],
  summarize,
  execute: (ctx, input) =>
    guarded(async () => {
      const body: ProposalBody = { kind: "linkNotes", links: input.links };
      if (ctx.scope && !withinScope(ctx.scope, body)) return { text: REFUSED(OUTSIDE) };
      await buildProposal(ctx.userId, body);
      return staged(input.links.map((link) => ({ tool: "linkNoteToTask", input: link })));
    }),
};

const stageArchiveItems: AgentTool<{ items: { type: "task" | "note"; id: string }[] }> = {
  name: "stageArchiveItems",
  description:
    "Stage archiving tasks or notes: items [{type: task|note, id}], at most 20. Archiving hides an item and can be undone; nothing is ever deleted. This does NOT archive anything: the person decides.",
  inputSchema: z.object({ items: z.array(operationSchemas.archiveItem).min(1).max(20) }),
  scope: "tasks:stage",
  risk: "LOCAL_REVERSIBLE",
  approval: "USER_SETTING",
  auditEvent: "agent.items.archived",
  kind: "stage",
  produces: ["archiveItem"],
  summarize,
  execute: (ctx, input) =>
    guarded(async () => {
      if (input.items.some((i) => !inScope(ctx.scope, i.type, i.id))) {
        return { text: REFUSED(OUTSIDE) };
      }
      if (input.items.some((i) => i.type === "note") && !has(ctx, "notes:stage")) {
        return { text: REFUSED("archiving notes is not allowed here.") };
      }
      const taskIds = input.items.filter((i) => i.type === "task").map((i) => i.id);
      const noteIds = input.items.filter((i) => i.type === "note").map((i) => i.id);
      const [t, n] = await Promise.all([
        ownedIds(ctx.userId, tasks, taskIds),
        ownedIds(ctx.userId, notes, noteIds),
      ]);
      if (t.size !== new Set(taskIds).size || n.size !== new Set(noteIds).size) {
        throw new AppError("NOT_FOUND");
      }
      return staged(input.items.map((item) => ({ tool: "archiveItem", input: item })));
    }),
};

const stageCreateComment: AgentTool<z.infer<typeof operationSchemas.createComment>> = {
  name: "stageCreateComment",
  description:
    "Stage a comment on a note or task the person may comment on. This does NOT post anything: the person decides.",
  inputSchema: operationSchemas.createComment,
  scope: "comments:stage",
  risk: "LOCAL_REVERSIBLE",
  approval: "USER_SETTING",
  auditEvent: "agent.comment.created",
  kind: "stage",
  produces: ["createComment"],
  summarize,
  execute: (ctx, input) =>
    guarded(async () => {
      const type = input.targetType === "NOTE" ? "note" : "task";
      if (!inScope(ctx.scope, type, input.targetId)) return { text: REFUSED(OUTSIDE) };
      // Comments are the one place an agent may act on a shared item, so the person's access is checked here.
      await requireAccess(ctx.userId, input.targetType, input.targetId, "comment");
      return staged([{ tool: "createComment", input }]);
    }),
};

export const STAGE_TOOLS = [
  stageCreateNote,
  stageCreateTasks,
  stageUpdateTasks,
  stageLinkNoteToTask,
  stageArchiveItems,
  stageCreateComment,
] as AgentTool[];
