import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import type { Tx } from "@/db/executor";
import { assertOwnedProject } from "@/db/mutations/guards";
import { createNote } from "@/db/mutations/notes";
import { assignToProject } from "@/db/mutations/projects";
import { addTagToItem } from "@/db/mutations/tags";
import { createTask, updateTask } from "@/db/mutations/tasks";
import { automationEffects, notifications, projects, tags, templates } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { addDays } from "@/lib/dates/calendar";
import { nextMondayOf, type DayPrefs } from "@/lib/dates/today";
import { getPreferences } from "@/lib/preferences";
import { applyPlaceholders, applyToTitle } from "@/lib/templates/placeholders";
import { isUsableTemplateDoc } from "@/lib/templates/schema";
import type { TiptapDoc } from "@/lib/editor/types";
import type { Subject } from "./conditions";
import { actionConfig, type ActionType } from "./definitions";
import { StepError } from "./messages";
import { applyAutomationText } from "./placeholders";

// What each action does (V3 feature 08 §2 and §4). `prepare` works out the exact values and checks that everything the action
// names still exists and is the owner's, and it writes nothing: `plan` (the dry run in Test) shows it, `execute` performs it.
// An action that creates something records an effect row in the same transaction as the thing it creates, under a key that
// names the run, the step and the item, so a retry finds the key and creates nothing a second time.

export type ActionContext = {
  userId: string;
  automationId: string;
  runId: string;
  stepIdx: number;
  subject: Subject | null;
  prefs: DayPrefs;
  now: Date;
  /** The person's day, "YYYY-MM-DD". */
  today: string;
};

export type Planned = { text: string };
export type Outcome = {
  /** Ids and counts only. Stored on the step. */
  result: Record<string, unknown>;
  /** What was created, for the audit row. */
  created: { type: string; id: string }[];
  /** How many things were created or changed. */
  changed: number;
};

type Prepared =
  | {
      kind: "create_note";
      title: string;
      projectId: string | null;
      templateId: string | null;
      linkTaskId: string | null;
      projectName: string | null;
    }
  | {
      kind: "create_task";
      title: string;
      projectId: string | null;
      dueDate: string | null;
      priority: string | null;
      projectName: string | null;
    }
  | { kind: "add_tag"; tagId: string; tagName: string }
  | { kind: "move_to_project"; projectId: string; projectName: string }
  | { kind: "set_due"; dueDate: string }
  | { kind: "notify" };

async function projectName(userId: string, id: string): Promise<string> {
  const [row] = await db
    .select({ name: projects.name })
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.userId, userId), isNull(projects.deletedAt)))
    .limit(1);
  if (!row) throw new StepError("PROJECT_GONE");
  return row.name;
}

function needSubject(ctx: ActionContext): Subject {
  if (!ctx.subject) throw new StepError("SUBJECT_REQUIRED");
  return ctx.subject;
}

function textContext(ctx: ActionContext) {
  const task = ctx.subject?.type === "task" ? ctx.subject : null;
  return { day: ctx.today, taskTitle: task?.title ?? null, taskProject: task?.projectName ?? null };
}

async function prepare(
  type: ActionType,
  rawConfig: unknown,
  ctx: ActionContext,
): Promise<Prepared> {
  switch (type) {
    case "create_note": {
      const c = actionConfig("create_note", rawConfig);
      const projectId =
        c.projectId ?? (c.useSubjectProject ? (ctx.subject?.projectId ?? null) : null);
      const name = projectId ? await projectName(ctx.userId, projectId) : null;
      let title = c.title ? applyAutomationText(c.title, textContext(ctx)) : "";
      if (c.templateId) {
        const [template] = await db
          .select({ titlePattern: templates.titlePattern, contentJson: templates.contentJson })
          .from(templates)
          .where(
            and(
              eq(templates.id, c.templateId),
              eq(templates.userId, ctx.userId),
              isNull(templates.deletedAt),
            ),
          )
          .limit(1);
        if (!template) throw new StepError("TEMPLATE_GONE");
        if (!isUsableTemplateDoc(template.contentJson)) throw new StepError("TEMPLATE_INVALID");
        if (!title) {
          title = applyToTitle(template.titlePattern, {
            day: ctx.today,
            now: ctx.now,
            timezone: ctx.prefs.timezone,
            title: "",
          });
        }
      }
      return {
        kind: "create_note",
        title,
        projectId,
        templateId: c.templateId ?? null,
        linkTaskId: c.linkToSubject && ctx.subject?.type === "task" ? ctx.subject.id : null,
        projectName: name,
      };
    }
    case "create_task": {
      const c = actionConfig("create_task", rawConfig);
      const projectId =
        c.projectId ?? (c.useSubjectProject ? (ctx.subject?.projectId ?? null) : null);
      const name = projectId ? await projectName(ctx.userId, projectId) : null;
      const title = applyAutomationText(c.title, textContext(ctx));
      return {
        kind: "create_task",
        title: title || "Untitled task",
        projectId,
        dueDate: c.dueInDays === undefined ? null : addDays(ctx.today, c.dueInDays),
        priority: c.priority ?? null,
        projectName: name,
      };
    }
    case "add_tag": {
      needSubject(ctx);
      const c = actionConfig("add_tag", rawConfig);
      const [row] = await db
        .select({ name: tags.name })
        .from(tags)
        .where(and(eq(tags.id, c.tagId), eq(tags.userId, ctx.userId)))
        .limit(1);
      if (!row) throw new StepError("TAG_GONE");
      return { kind: "add_tag", tagId: c.tagId, tagName: row.name };
    }
    case "move_to_project": {
      const subject = needSubject(ctx);
      const c = actionConfig("move_to_project", rawConfig);
      const name = await projectName(ctx.userId, c.projectId);
      if (subject.type === "task") {
        // A subtask follows its parent: the mutation refuses it, and so does the dry run.
        const { tasks } = await import("@/db/schema");
        const [row] = await db
          .select({ parentTaskId: tasks.parentTaskId })
          .from(tasks)
          .where(and(eq(tasks.id, subject.id), eq(tasks.userId, ctx.userId)))
          .limit(1);
        if (row?.parentTaskId) throw new StepError("SUBTASK_PROJECT");
      }
      return { kind: "move_to_project", projectId: c.projectId, projectName: name };
    }
    case "set_due": {
      const subject = needSubject(ctx);
      if (subject.type !== "task") throw new StepError("NOT_A_TASK");
      const c = actionConfig("set_due", rawConfig);
      return {
        kind: "set_due",
        dueDate:
          c.mode === "NEXT_MONDAY" ? nextMondayOf(ctx.prefs, ctx.now) : addDays(ctx.today, c.days),
      };
    }
    case "notify":
      return { kind: "notify" };
  }
}

/** The dry run: what this action would do right now. Writes nothing. Throws `StepError` for a problem the person must fix. */
export async function planAction(
  type: ActionType,
  config: unknown,
  ctx: ActionContext,
): Promise<Planned> {
  const p = await prepare(type, config, ctx);
  const where = (name: string | null) => (name ? ` in “${name}”` : "");
  switch (p.kind) {
    case "create_note":
      return {
        text: `Would create a note${p.title ? ` titled “${p.title}”` : ""}${where(p.projectName)}${p.linkTaskId ? ", linked to the task" : ""}.`,
      };
    case "create_task":
      return {
        text: `Would create the task “${p.title}”${where(p.projectName)}${p.dueDate ? `, due ${p.dueDate}` : ""}.`,
      };
    case "add_tag":
      return { text: `Would add the tag “${p.tagName}”.` };
    case "move_to_project":
      return { text: `Would move it to “${p.projectName}”.` };
    case "set_due":
      return { text: `Would set the due date to ${p.dueDate}.` };
    case "notify":
      return { text: "Would send you a notification." };
  }
}

/** Runs the effect once under `key`; a second call with the same key returns what the first made. */
async function once(
  tx: Tx,
  ctx: ActionContext,
  n: number,
  entityType: string,
  make: () => Promise<string>,
): Promise<{ id: string; fresh: boolean }> {
  const key = `${ctx.runId}:${ctx.stepIdx}:${n}`;
  const [existing] = await tx
    .select({ entityId: automationEffects.entityId })
    .from(automationEffects)
    .where(eq(automationEffects.key, key))
    .limit(1);
  if (existing) return { id: existing.entityId, fresh: false };
  const id = await make();
  await tx.insert(automationEffects).values({ key, runId: ctx.runId, entityType, entityId: id });
  return { id, fresh: true };
}

export async function executeAction(
  type: ActionType,
  config: unknown,
  ctx: ActionContext,
): Promise<Outcome> {
  const p = await prepare(type, config, ctx);
  const { userId } = ctx;
  switch (p.kind) {
    case "create_note": {
      const made = await db.transaction(async (tx) =>
        once(tx, ctx, 0, "note", async () => {
          if (p.projectId) await assertOwnedProject(tx, userId, p.projectId);
          let contentJson: TiptapDoc | undefined;
          if (p.templateId) {
            const [template] = await tx
              .select({ contentJson: templates.contentJson, emoji: templates.emoji })
              .from(templates)
              .where(and(eq(templates.id, p.templateId), eq(templates.userId, userId)))
              .limit(1);
            if (!template) throw new StepError("TEMPLATE_GONE");
            contentJson = applyPlaceholders(template.contentJson, {
              day: ctx.today,
              now: ctx.now,
              timezone: ctx.prefs.timezone,
              title: p.title,
            });
          }
          const created = await createNote(
            userId,
            {
              title: p.title,
              projectId: p.projectId,
              contentJson,
              linkTaskId: p.linkTaskId,
              fromTemplateId: p.templateId,
            },
            tx,
          );
          return created.id;
        }),
      );
      return {
        result: { noteId: made.id, reused: !made.fresh },
        created: made.fresh ? [{ type: "note", id: made.id }] : [],
        changed: made.fresh ? 1 : 0,
      };
    }
    case "create_task": {
      const { defaultTaskPriority } = await getPreferences(userId);
      const made = await db.transaction(async (tx) =>
        once(tx, ctx, 0, "task", async () => {
          const task = await createTask(
            userId,
            { title: p.title, projectId: p.projectId, dueDate: p.dueDate },
            { priority: (p.priority as typeof defaultTaskPriority | null) ?? defaultTaskPriority },
            tx,
          );
          return task.id;
        }),
      );
      return {
        result: { taskId: made.id, reused: !made.fresh },
        created: made.fresh ? [{ type: "task", id: made.id }] : [],
        changed: made.fresh ? 1 : 0,
      };
    }
    case "add_tag": {
      const subject = needSubject(ctx);
      await addTagToItem(userId, subject.type, subject.id, p.tagId);
      return { result: { itemId: subject.id, tagId: p.tagId }, created: [], changed: 1 };
    }
    case "move_to_project": {
      const subject = needSubject(ctx);
      await assignToProject(userId, {
        itemType: subject.type,
        itemId: subject.id,
        projectId: p.projectId,
      });
      return { result: { itemId: subject.id, projectId: p.projectId }, created: [], changed: 1 };
    }
    case "set_due": {
      const subject = needSubject(ctx);
      await updateTask(userId, { id: subject.id, dueDate: p.dueDate });
      return { result: { itemId: subject.id }, created: [], changed: 1 };
    }
    case "notify": {
      const made = await db.transaction(async (tx) =>
        once(tx, ctx, 0, "notification", async () => {
          const [row] = await tx
            .insert(notifications)
            .values({
              userId,
              kind: "AUTOMATION_NOTIFY",
              resourceType: "AUTOMATION",
              resourceId: ctx.automationId,
            })
            .returning({ id: notifications.id });
          if (!row) throw new AppError("INTERNAL_ERROR");
          return row.id;
        }),
      );
      return {
        result: { notificationId: made.id, reused: !made.fresh },
        created: [],
        changed: made.fresh ? 1 : 0,
      };
    }
  }
}

/** A short, content-free line for the run's summary: "created a note". */
export function summaryWord(type: ActionType): string {
  return {
    create_note: "created a note",
    create_task: "created a task",
    add_tag: "added a tag",
    move_to_project: "moved an item",
    set_due: "set a due date",
    notify: "sent a notification",
  }[type];
}
