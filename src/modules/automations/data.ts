import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import type { Executor } from "@/db/executor";
import { noteTags, notes, projects, tags, taskTags, tasks, templates } from "@/db/schema";
import { AppError } from "@/lib/errors";
import type { Subject } from "./conditions";
import {
  ACTIONS,
  CONDITIONS,
  actionConfig,
  conditionConfig,
  type ActionType,
  type ConditionType,
  type Labels,
} from "./definitions";

// Reads an automation needs: the item a run acts on (always loaded fresh, by id, with the owner's scope), the names the preview
// uses, and the check that every project, tag and template an automation names is the owner's own. The check runs when it is
// saved and again when it runs (V3 feature 08 §5).

export async function loadSubject(
  userId: string,
  type: "task" | "note",
  id: string,
  executor: Executor = db,
): Promise<Subject | null> {
  if (type === "task") {
    const [row] = await executor
      .select({
        id: tasks.id,
        title: tasks.title,
        projectId: tasks.projectId,
        priority: tasks.priority,
        dueDate: tasks.dueDate,
        projectName: projects.name,
      })
      .from(tasks)
      .leftJoin(projects, and(eq(projects.id, tasks.projectId), isNull(projects.deletedAt)))
      .where(and(eq(tasks.id, id), eq(tasks.userId, userId), isNull(tasks.deletedAt)))
      .limit(1);
    if (!row) return null;
    const tagRows = await executor
      .select({ tagId: taskTags.tagId })
      .from(taskTags)
      .where(and(eq(taskTags.taskId, id), eq(taskTags.userId, userId)));
    return {
      type,
      id,
      title: row.title,
      projectId: row.projectId,
      projectName: row.projectName ?? null,
      tagIds: tagRows.map((t) => t.tagId),
      priority: row.priority,
      dueDate: row.dueDate,
    };
  }
  const [row] = await executor
    .select({
      id: notes.id,
      title: notes.title,
      projectId: notes.projectId,
      projectName: projects.name,
    })
    .from(notes)
    .leftJoin(projects, and(eq(projects.id, notes.projectId), isNull(projects.deletedAt)))
    .where(and(eq(notes.id, id), eq(notes.userId, userId), isNull(notes.deletedAt)))
    .limit(1);
  if (!row) return null;
  const tagRows = await executor
    .select({ tagId: noteTags.tagId })
    .from(noteTags)
    .where(and(eq(noteTags.noteId, id), eq(noteTags.userId, userId)));
  return {
    type,
    id,
    title: row.title,
    projectId: row.projectId,
    projectName: row.projectName ?? null,
    tagIds: tagRows.map((t) => t.tagId),
  };
}

export type References = { projects: Set<string>; tags: Set<string>; templates: Set<string> };

type Defn = {
  conditions: { type: ConditionType; config: unknown }[];
  actions: { type: ActionType; config: unknown }[];
};

/** Every project, tag and template id a definition names. Invalid configs are ignored here (validation reports them). */
export function referencesOf(def: Defn): References {
  const refs: References = { projects: new Set(), tags: new Set(), templates: new Set() };
  for (const c of def.conditions) {
    const parsed = CONDITIONS[c.type].config.safeParse(c.config);
    if (!parsed.success) continue;
    const v = parsed.data as { projectId?: string; tagId?: string };
    if (v.projectId) refs.projects.add(v.projectId);
    if (v.tagId) refs.tags.add(v.tagId);
  }
  for (const a of def.actions) {
    const parsed = ACTIONS[a.type].config.safeParse(a.config);
    if (!parsed.success) continue;
    const v = parsed.data as { projectId?: string; tagId?: string; templateId?: string };
    if (v.projectId) refs.projects.add(v.projectId);
    if (v.tagId) refs.tags.add(v.tagId);
    if (v.templateId) refs.templates.add(v.templateId);
  }
  return refs;
}

async function liveProjects(userId: string, ids: string[]) {
  if (ids.length === 0) return [];
  return db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(eq(projects.userId, userId), isNull(projects.deletedAt), inArray(projects.id, ids)));
}
async function liveTags(userId: string, ids: string[]) {
  if (ids.length === 0) return [];
  return db
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(and(eq(tags.userId, userId), inArray(tags.id, ids)));
}
async function liveTemplates(userId: string, ids: string[]) {
  if (ids.length === 0) return [];
  return db
    .select({ id: templates.id, name: templates.name })
    .from(templates)
    .where(
      and(eq(templates.userId, userId), isNull(templates.deletedAt), inArray(templates.id, ids)),
    );
}

/** Throws if the definition names a project, tag or template that is not the person's own (or is gone). */
export async function assertReferencesOwned(userId: string, def: Defn): Promise<void> {
  const refs = referencesOf(def);
  const [p, t, tp] = await Promise.all([
    liveProjects(userId, [...refs.projects]),
    liveTags(userId, [...refs.tags]),
    liveTemplates(userId, [...refs.templates]),
  ]);
  const fieldErrors: Record<string, string> = {};
  if (p.length !== refs.projects.size) fieldErrors.project = "Choose a project of your own.";
  if (t.length !== refs.tags.size) fieldErrors.tag = "Choose a tag of your own.";
  if (tp.length !== refs.templates.size) fieldErrors.template = "Choose a template of your own.";
  if (Object.keys(fieldErrors).length > 0) {
    throw new AppError("VALIDATION_ERROR", "Something this automation uses is not available.", {
      fieldErrors,
    });
  }
}

/** Names for the preview sentence(s). A missing name reads as a general word. */
export async function loadLabels(userId: string, defs: Defn | Defn[]): Promise<Labels> {
  const refs: References = { projects: new Set(), tags: new Set(), templates: new Set() };
  for (const def of Array.isArray(defs) ? defs : [defs]) {
    const r = referencesOf(def);
    r.projects.forEach((x) => refs.projects.add(x));
    r.tags.forEach((x) => refs.tags.add(x));
    r.templates.forEach((x) => refs.templates.add(x));
  }
  const [p, t, tp] = await Promise.all([
    liveProjects(userId, [...refs.projects]),
    liveTags(userId, [...refs.tags]),
    liveTemplates(userId, [...refs.templates]),
  ]);
  const byId = (rows: { id: string; name: string }[]) => new Map(rows.map((r) => [r.id, r.name]));
  const pm = byId(p);
  const tm = byId(t);
  const tpm = byId(tp);
  return { project: (id) => pm.get(id), tag: (id) => tm.get(id), template: (id) => tpm.get(id) };
}

// Re-export for callers that parse stored configs.
export { actionConfig, conditionConfig };
