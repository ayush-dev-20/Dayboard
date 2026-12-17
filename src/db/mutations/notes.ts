import "server-only";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { inTransaction, type Executor, type Tx } from "@/db/executor";
import { assertOwnedNote, assertOwnedProject, assertOwnedTask } from "@/db/mutations/guards";
import { projectDoc, syncNoteLinks } from "@/db/mutations/note-links";
import { orderAtTopOf } from "@/db/mutations/note-tree";
import { noteCollabDocs, notes, taskNotes } from "@/db/schema";
import { env } from "@/lib/env";
import { emit } from "@/modules/events/emit";
import { AppError } from "@/lib/errors";
import { noteEditorIds } from "@/modules/permissions/editors";
import { orderBetween, renumber } from "@/lib/tasks/ordering";
import { subNotesToLinks } from "@/lib/editor/clipboard/fit";
import type { TiptapDoc } from "@/lib/editor/types";
import type { CreateNoteInput } from "@/lib/validations/notes";

// Trash, archive and everything that moves a note live in `note-tree.ts`; they are re-exported here
// so the rest of the app keeps one place to import notes from.
export {
  archiveNote,
  createSubNote,
  deleteNote,
  moveNote,
  permanentlyDeleteNote,
  restoreNote,
  restoreNoteAsTopLevel,
} from "@/db/mutations/note-tree";

// Every function takes the signed-in person's id first and puts it in every WHERE clause. Someone
// else's note behaves exactly like one that doesn't exist.

export const LIVE_NOTE_MESSAGE =
  "This note is being edited together with other people. Reload the page to join.";

/**
 * While people are editing a note together (V3 feature 05, a `note_collab_docs` row exists), the shared document is the
 * truth and the projector writes `notes`. An ordinary save from an old tab would be overwritten at the next projection,
 * so it is refused and the editor reloads into live mode.
 */
async function assertNotLive(executor: Executor, noteId: string): Promise<void> {
  const [row] = await executor
    .select({ noteId: noteCollabDocs.noteId })
    .from(noteCollabDocs)
    .where(eq(noteCollabDocs.noteId, noteId))
    .limit(1);
  if (!row) return;
  // A live document that nobody can edit any more (the last editor was removed) or that the service no longer runs
  // for (`COLLAB_URL` cleared) is retired here: the service already projected it when the last person left.
  if (env.collabEnabled && (await noteEditorIds(noteId, executor)).length > 0)
    throw new AppError("CONFLICT", LIVE_NOTE_MESSAGE);
  await executor.delete(noteCollabDocs).where(eq(noteCollabDocs.noteId, noteId));
}

const EMPTY_DOC: TiptapDoc = { type: "doc", content: [] };

/** `note.updated` for a save. Coalesced inside `emit`: at most one per note every five minutes. */
async function emitNoteUpdated(
  tx: Tx,
  ownerId: string,
  id: string,
  projectId: string | null,
): Promise<void> {
  await emit(tx, {
    type: "note.updated",
    entity: { type: "note", id },
    ownerId,
    payload: { projectId: projectId ?? undefined },
  });
}

function owned(userId: string, id: string, includeDeleted = false) {
  return and(
    eq(notes.id, id),
    eq(notes.userId, userId),
    includeDeleted ? undefined : isNull(notes.deletedAt),
  );
}

export async function createNote(
  userId: string,
  input: CreateNoteInput & { createdBy?: string | null; fromTemplateId?: string | null },
  outer?: Tx,
): Promise<{ id: string; version: number }> {
  return inTransaction(outer, async (tx) => {
    if (input.projectId) await assertOwnedProject(tx, userId, input.projectId);
    if (input.linkTaskId) await assertOwnedTask(tx, userId, input.linkTaskId);

    const doc = input.contentJson ?? EMPTY_DOC;
    const { text, titles } = await projectDoc(tx, userId, doc);
    const [created] = await tx
      .insert(notes)
      .values({
        userId,
        createdByUserId: input.createdBy ?? null,
        // A new note goes to the top of the top level (boards, the tree).
        sortOrder: await orderAtTopOf(tx, userId, null),
        projectId: input.projectId ?? null,
        title: input.title ?? "",
        emoji: input.emoji ?? null,
        contentJson: doc,
        contentText: text,
      })
      .returning({ id: notes.id, version: notes.version });
    if (!created) throw new AppError("INTERNAL_ERROR");
    await syncNoteLinks(tx, userId, { type: "NOTE", id: created.id }, doc, titles);

    if (input.linkTaskId) {
      await tx.insert(taskNotes).values({ taskId: input.linkTaskId, noteId: created.id, userId });
    }
    await emit(tx, {
      type: "note.created",
      entity: { type: "note", id: created.id },
      ownerId: userId,
      payload: {
        projectId: input.projectId ?? undefined,
        fromTemplateId: input.fromTemplateId ?? undefined,
      },
    });
    return created;
  });
}

export type SaveResult =
  | { outcome: "saved"; version: number; updatedAt: string }
  /** Someone (another tab or device) saved first. `version` is the latest on the server. */
  | { outcome: "conflict"; version: number };

async function conflictOrMissing(
  executor: Executor,
  userId: string,
  id: string,
): Promise<SaveResult> {
  const [current] = await executor
    .select({ version: notes.version })
    .from(notes)
    .where(owned(userId, id))
    .limit(1);
  if (!current) throw new AppError("NOT_FOUND");
  return { outcome: "conflict", version: current.version };
}

/**
 * Saves the document only if the note is still at the version the editor started from. The
 * plain-text copy is rebuilt here from the saved JSON; the client never sends it.
 */
export async function saveNoteContent(
  userId: string,
  // `updatedBy`: the person saving when that is not the owner; null when the owner saves.
  input: { id: string; contentJson: TiptapDoc; baseVersion: number; updatedBy?: string | null },
): Promise<SaveResult> {
  return db.transaction(async (tx) => {
    await assertNotLive(tx, input.id);
    const doc = await forNoteKind(tx, userId, input.id, input.contentJson);
    const { text, titles } = await projectDoc(tx, userId, doc);
    const [row] = await tx
      .update(notes)
      .set({
        contentJson: doc,
        contentText: text,
        updatedByUserId: input.updatedBy ?? null,
        version: sql`${notes.version} + 1`,
      })
      .where(and(owned(userId, input.id), eq(notes.version, input.baseVersion)))
      .returning({
        version: notes.version,
        updatedAt: notes.updatedAt,
        projectId: notes.projectId,
      });
    if (!row) return conflictOrMissing(tx, userId, input.id);
    await syncNoteLinks(tx, userId, { type: "NOTE", id: input.id }, doc, titles);
    await emitNoteUpdated(tx, userId, input.id, row.projectId);
    return { outcome: "saved", version: row.version, updatedAt: row.updatedAt.toISOString() };
  });
}

/**
 * A journal entry holds no sub-note blocks (V3 feature 02 §3), so the hierarchy never has a note under a
 * dated one. A block that arrives anyway (a paste from another note) is kept as a link. Ordinary notes pass
 * through, and the extra read only happens when the text has a sub-note block at all.
 */
async function forNoteKind(
  executor: Executor,
  userId: string,
  id: string,
  doc: TiptapDoc,
): Promise<TiptapDoc> {
  if (!JSON.stringify(doc).includes('"subNote"')) return doc;
  const [row] = await executor
    .select({ journalDate: notes.journalDate })
    .from(notes)
    .where(owned(userId, id))
    .limit(1);
  if (!row?.journalDate) return doc;
  return { ...doc, content: subNotesToLinks(doc.content ?? []) };
}

export async function saveNoteTitle(
  userId: string,
  input: { id: string; title: string; baseVersion: number; updatedBy?: string | null },
): Promise<SaveResult> {
  await assertNotLive(db, input.id);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(notes)
      .set({
        title: input.title,
        updatedByUserId: input.updatedBy ?? null,
        version: sql`${notes.version} + 1`,
      })
      .where(and(owned(userId, input.id), eq(notes.version, input.baseVersion)))
      .returning({
        version: notes.version,
        updatedAt: notes.updatedAt,
        projectId: notes.projectId,
      });
    if (!row) return conflictOrMissing(tx, userId, input.id);
    await emitNoteUpdated(tx, userId, input.id, row.projectId);
    return {
      outcome: "saved",
      version: row.version,
      updatedAt: row.updatedAt.toISOString(),
    } as const;
  });
}

/** Emoji only here; the project goes through `assignToProject`. Does not touch `version`. */
export async function updateNoteEmoji(
  userId: string,
  id: string,
  emoji: string | null,
): Promise<void> {
  await assertNotLive(db, id);
  const [row] = await db
    .update(notes)
    .set({ emoji })
    .where(owned(userId, id))
    .returning({ id: notes.id });
  if (!row) throw new AppError("NOT_FOUND");
}

/**
 * The projector's write (V3 feature 05 §4): the shared document's text, title and emoji go into the note's ordinary columns
 * through the same pieces an ordinary save uses (the text copy, the titles of linked notes, `note_links`), with no
 * version check, because the live document is the truth while it exists. `owner` is the note's owner.
 */
export async function projectNoteFromLive(
  owner: string,
  input: {
    id: string;
    contentJson: TiptapDoc;
    title: string;
    emoji: string | null;
    updatedBy: string | null;
  },
): Promise<{ version: number } | null> {
  return db.transaction(async (tx) => {
    const doc = await forNoteKind(tx, owner, input.id, input.contentJson);
    const { text, titles } = await projectDoc(tx, owner, doc);
    const [row] = await tx
      .update(notes)
      .set({
        contentJson: doc,
        contentText: text,
        title: input.title,
        emoji: input.emoji,
        updatedByUserId: input.updatedBy,
        version: sql`${notes.version} + 1`,
      })
      .where(owned(owner, input.id))
      .returning({ version: notes.version, projectId: notes.projectId });
    if (!row) return null;
    await syncNoteLinks(tx, owner, { type: "NOTE", id: input.id }, doc, titles);
    await emitNoteUpdated(tx, owner, input.id, row.projectId);
    return { version: row.version };
  });
}

/** Both the task and the note must be the person's, or this is NOT_FOUND. Linking twice is a no-op. */
export async function linkTaskNote(userId: string, taskId: string, noteId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await assertOwnedTask(tx, userId, taskId);
    await assertOwnedNote(tx, userId, noteId);
    await tx.insert(taskNotes).values({ taskId, noteId, userId }).onConflictDoNothing();
  });
}

export async function unlinkTaskNote(
  userId: string,
  taskId: string,
  noteId: string,
): Promise<void> {
  await db
    .delete(taskNotes)
    .where(
      and(eq(taskNotes.taskId, taskId), eq(taskNotes.noteId, noteId), eq(taskNotes.userId, userId)),
    );
}

/**
 * Manual order of notes (V2 feature 06 §2): `beforeId` is the note that will sit just above the
 * moved one, `afterId` just below. Does not touch `updated_at`: arranging notes on a board is not
 * editing them.
 */
export async function reorderNote(
  userId: string,
  input: { id: string; beforeId?: string | null; afterId?: string | null },
): Promise<{ sortOrder: number }> {
  return db.transaction(async (tx) => {
    await assertOwnedNote(tx, userId, input.id);
    const siblings = and(eq(notes.userId, userId), isNull(notes.deletedAt));

    async function neighbour(neighbourId: string | null | undefined) {
      if (!neighbourId) return null;
      if (neighbourId === input.id) {
        throw new AppError("VALIDATION_ERROR", "A note can't go next to itself.");
      }
      const [row] = await tx
        .select({ id: notes.id, sortOrder: notes.sortOrder })
        .from(notes)
        .where(and(siblings, eq(notes.id, neighbourId)))
        .limit(1);
      if (!row) throw new AppError("NOT_FOUND");
      return row;
    }

    const above = await neighbour(input.beforeId);
    const below = await neighbour(input.afterId);
    const { order, needsRenumber } = orderBetween(
      above?.sortOrder ?? null,
      below?.sortOrder ?? null,
    );
    const keepUpdatedAt = { updatedAt: sql`${notes.updatedAt}` };

    if (!needsRenumber) {
      await tx
        .update(notes)
        .set({ sortOrder: order, ...keepUpdatedAt })
        .where(owned(userId, input.id));
      return { sortOrder: order };
    }

    const others = await tx
      .select({ id: notes.id })
      .from(notes)
      .where(and(siblings, ne(notes.id, input.id)))
      .orderBy(asc(notes.sortOrder), asc(notes.createdAt));
    const ids = others.map((r) => r.id);
    const at = above ? ids.indexOf(above.id) + 1 : below ? ids.indexOf(below.id) : ids.length;
    ids.splice(at, 0, input.id);
    const fresh = renumber(ids);
    for (const [noteId, sortOrder] of fresh) {
      await tx
        .update(notes)
        .set({ sortOrder, ...keepUpdatedAt })
        .where(owned(userId, noteId));
    }
    return { sortOrder: fresh.get(input.id) as number };
  });
}
