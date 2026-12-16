import "server-only";
import { and, eq, inArray, or, type SQL } from "drizzle-orm";
import { db } from "@/db/client";
import type { Executor } from "@/db/executor";
import { notes, projects, resourceGrants, tasks } from "@/db/schema";
import { ancestorsOf } from "./access";

// "Who, other than the owner, may edit this note?" (V3 feature 05 §2). The reverse of `resolveAccess`: the grantees with the
// EDITOR role on the note, on a note above it, or on its project. A note is live only while this list is not empty. A
// journal entry, a note in Trash and a note in a project in Trash have none.

export async function noteEditorIds(noteId: string, executor: Executor = db): Promise<string[]> {
  const [note] = await executor
    .select({
      ownerId: notes.userId,
      projectId: notes.projectId,
      deletedAt: notes.deletedAt,
      journalDate: notes.journalDate,
    })
    .from(notes)
    .where(eq(notes.id, noteId))
    .limit(1);
  if (!note || note.deletedAt || note.journalDate) return [];

  const reach: SQL[] = [];
  if (note.projectId) {
    const [project] = await executor
      .select({ deletedAt: projects.deletedAt })
      .from(projects)
      .where(eq(projects.id, note.projectId))
      .limit(1);
    if (project && !project.deletedAt)
      reach.push(
        and(
          eq(resourceGrants.resourceType, "PROJECT"),
          eq(resourceGrants.resourceId, note.projectId),
        )!,
      );
  }
  const chain = await ancestorsOf(executor, noteId);
  reach.push(
    and(eq(resourceGrants.resourceType, "NOTE"), inArray(resourceGrants.resourceId, chain))!,
  );

  const rows = await executor
    .select({ granteeId: resourceGrants.granteeId })
    .from(resourceGrants)
    .where(
      and(
        eq(resourceGrants.role, "EDITOR"),
        eq(resourceGrants.ownerId, note.ownerId),
        or(...reach),
      ),
    );
  return [...new Set(rows.map((r) => r.granteeId))];
}

export type PersonWithAccess = {
  userId: string;
  role: "OWNER" | "EDITOR" | "COMMENTER" | "VIEWER";
};

const RANK = { OWNER: 4, EDITOR: 3, COMMENTER: 2, VIEWER: 1 } as const;

/**
 * Everyone who may read a note or a task, with their highest role (V3 feature 06 §3): the owner, and every grantee through
 * the item's project or, for a note, through it or a note above it. Used for mentions, notification recipients and thread
 * participants. Empty for an item that is gone, in Trash, a journal entry or a sticky note (no grant reaches those).
 */
export async function peopleWithAccess(
  type: "NOTE" | "TASK",
  id: string,
  executor: Executor = db,
): Promise<PersonWithAccess[]> {
  let ownerId: string;
  let projectId: string | null;
  let noteId: string | null = null;
  let reachable = true;
  if (type === "NOTE") {
    const [n] = await executor
      .select({
        ownerId: notes.userId,
        projectId: notes.projectId,
        deletedAt: notes.deletedAt,
        journalDate: notes.journalDate,
      })
      .from(notes)
      .where(eq(notes.id, id))
      .limit(1);
    if (!n || n.deletedAt) return [];
    ownerId = n.ownerId;
    projectId = n.projectId;
    noteId = id;
    reachable = !n.journalDate;
  } else {
    const [t] = await executor
      .select({
        ownerId: tasks.userId,
        projectId: tasks.projectId,
        deletedAt: tasks.deletedAt,
        kind: tasks.kind,
      })
      .from(tasks)
      .where(eq(tasks.id, id))
      .limit(1);
    if (!t || t.deletedAt) return [];
    ownerId = t.ownerId;
    projectId = t.projectId;
    reachable = t.kind !== "STICKY";
  }

  const people = new Map<string, PersonWithAccess["role"]>([[ownerId, "OWNER"]]);
  if (!reachable) return [{ userId: ownerId, role: "OWNER" }];

  const reach: SQL[] = [];
  if (projectId) {
    const [project] = await executor
      .select({ deletedAt: projects.deletedAt })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (project && !project.deletedAt)
      reach.push(
        and(eq(resourceGrants.resourceType, "PROJECT"), eq(resourceGrants.resourceId, projectId))!,
      );
  }
  if (noteId) {
    const chain = await ancestorsOf(executor, noteId);
    reach.push(
      and(eq(resourceGrants.resourceType, "NOTE"), inArray(resourceGrants.resourceId, chain))!,
    );
  }
  if (reach.length > 0) {
    const rows = await executor
      .select({ granteeId: resourceGrants.granteeId, role: resourceGrants.role })
      .from(resourceGrants)
      .where(and(eq(resourceGrants.ownerId, ownerId), or(...reach)));
    for (const row of rows) {
      const role = row.role as PersonWithAccess["role"];
      const have = people.get(row.granteeId);
      if (!have || RANK[role] > RANK[have]) people.set(row.granteeId, role);
    }
  }
  return [...people].map(([userId, role]) => ({ userId, role }));
}
