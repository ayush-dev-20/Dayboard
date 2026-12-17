import "server-only";
import { and, asc, count, desc, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { createTask } from "@/db/mutations/tasks";
import { linkTaskNote } from "@/db/mutations/notes";
import { commentThreads, comments, notes, tasks, user } from "@/db/schema";
import { getPreferences } from "@/lib/preferences";
import type { CommentDTO, MentionableDTO, ThreadDTO, ThreadsDTO } from "@/lib/comments/dto";
import {
  COMMENTS_PER_ITEM,
  COMMENTS_PER_MINUTE,
  clipQuote,
  parseMentions,
  taskTitleFromComment,
} from "@/lib/comments/rules";
import { AppError } from "@/lib/errors";
import { can, requireAccess, resolveAccess } from "@/modules/permissions/access";
import { createdByFor, ownerForNew } from "@/modules/permissions/acting";
import { peopleWithAccess } from "@/modules/permissions/editors";
import type { Role } from "@/modules/permissions/types";
import { emailMentions, notifyForComment } from "./notifications";
import { emit } from "@/modules/events/emit";

// Threads and comments (V3 feature 06). The action checks the person against the item with the permissions module; rows are
// the owner's (`owner_id`). Nothing here puts a comment's text in a log.

export type CommentTarget = "NOTE" | "TASK";
type Executor = Pick<typeof db, "select" | "insert" | "update" | "delete" | "execute">;

const FORMER_MEMBER = null;

/** The item must exist and be live: a thread on something in Trash cannot be started or answered. */
async function assertLive(target: CommentTarget, id: string, executor: Executor = db) {
  if (target === "NOTE") {
    const [row] = await executor
      .select({ deletedAt: notes.deletedAt, journalDate: notes.journalDate })
      .from(notes)
      .where(eq(notes.id, id));
    if (!row || row.deletedAt) throw new AppError("NOT_FOUND");
    if (row.journalDate)
      throw new AppError("VALIDATION_ERROR", "Journal entries can't have comments.");
    return;
  }
  const [row] = await executor
    .select({ deletedAt: tasks.deletedAt })
    .from(tasks)
    .where(eq(tasks.id, id));
  if (!row || row.deletedAt) throw new AppError("NOT_FOUND");
}

/** Mentions must be people who can see the item; a mention never grants access. */
async function checkMentions(target: CommentTarget, id: string, body: string): Promise<string[]> {
  const mentions = parseMentions(body);
  if (mentions.length === 0) return [];
  const people = new Set((await peopleWithAccess(target, id)).map((p) => p.userId));
  const outsiders = mentions.filter((m) => !people.has(m));
  if (outsiders.length > 0)
    throw new AppError("VALIDATION_ERROR", "Share this with them first.", {
      fieldErrors: { body: "Share this with them first." },
    });
  return mentions;
}

async function enforceLimits(actorId: string, target: CommentTarget, id: string, now: Date) {
  const since = new Date(now.getTime() - 60_000);
  const [[recent], [onItem]] = await Promise.all([
    db
      .select({ n: count() })
      .from(comments)
      .where(and(eq(comments.authorId, actorId), gt(comments.createdAt, since))),
    db
      .select({ n: count() })
      .from(comments)
      .innerJoin(commentThreads, eq(commentThreads.id, comments.threadId))
      .where(and(eq(commentThreads.targetType, target), eq(commentThreads.targetId, id))),
  ]);
  if ((recent?.n ?? 0) >= COMMENTS_PER_MINUTE)
    throw new AppError("RATE_LIMITED", "You're commenting very fast. Wait a moment.");
  if ((onItem?.n ?? 0) >= COMMENTS_PER_ITEM)
    throw new AppError("RATE_LIMITED", "This item has reached its limit of comments.");
}

// --- reading ---------------------------------------------------------------------------------------------------------

async function toThreadDTOs(
  actorId: string,
  role: Role,
  rows: (typeof commentThreads.$inferSelect)[],
): Promise<{ threads: ThreadDTO[]; names: Record<string, string> }> {
  if (rows.length === 0) return { threads: [], names: {} };
  const commentRows = await db
    .select()
    .from(comments)
    .where(
      inArray(
        comments.threadId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(comments.createdAt), asc(comments.id));

  const ids = new Set<string>();
  for (const r of rows) {
    if (r.resolvedBy) ids.add(r.resolvedBy);
  }
  for (const c of commentRows) {
    if (c.authorId) ids.add(c.authorId);
    for (const m of c.mentions) ids.add(m);
  }
  const people = ids.size
    ? await db
        .select({ id: user.id, name: user.name })
        .from(user)
        .where(inArray(user.id, [...ids]))
    : [];
  const names = Object.fromEntries(people.map((p) => [p.id, p.name]));

  const dtoOf = (c: typeof comments.$inferSelect): CommentDTO => {
    const mine = c.authorId === actorId;
    const system = c.system?.startsWith("TASK_CREATED:")
      ? ({ kind: "TASK_CREATED", taskId: c.system.slice("TASK_CREATED:".length) } as const)
      : null;
    const deleted = c.deletedAt !== null;
    return {
      id: c.id,
      threadId: c.threadId,
      author:
        c.authorId && names[c.authorId]
          ? { id: c.authorId, name: names[c.authorId]! }
          : FORMER_MEMBER,
      body: deleted ? "" : c.body,
      deleted,
      system,
      createdAt: c.createdAt.toISOString(),
      editedAt: c.editedAt ? c.editedAt.toISOString() : null,
      canEdit: mine && !deleted && !system,
      canDelete: (mine || role === "OWNER") && !deleted && !system,
    };
  };

  const byThread = new Map<string, CommentDTO[]>();
  for (const c of commentRows)
    byThread.set(c.threadId, [...(byThread.get(c.threadId) ?? []), dtoOf(c)]);

  return {
    names,
    threads: rows.map((r) => ({
      id: r.id,
      targetType: r.targetType as CommentTarget,
      targetId: r.targetId,
      anchorBlockId: r.anchorBlockId,
      anchorQuote: r.anchorQuote,
      status: r.status as "OPEN" | "RESOLVED",
      resolvedBy: r.resolvedBy ? (names[r.resolvedBy] ?? null) : null,
      resolvedAt: r.resolvedAt ? r.resolvedAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
      lastCommentAt: r.lastCommentAt.toISOString(),
      comments: byThread.get(r.id) ?? [],
      names,
    })),
  };
}

/** The threads on one item, open ones first, newest activity first. NOT_FOUND without read access. */
export async function listThreads(
  actorId: string,
  target: CommentTarget,
  id: string,
): Promise<ThreadsDTO> {
  const access = await requireAccess(actorId, target, id, "read");
  const rows = await db
    .select()
    .from(commentThreads)
    .where(
      and(
        eq(commentThreads.targetType, target),
        eq(commentThreads.targetId, id),
        eq(commentThreads.ownerId, access.ownerId),
      ),
    )
    .orderBy(
      sql`case ${commentThreads.status} when 'OPEN' then 0 else 1 end`,
      desc(commentThreads.lastCommentAt),
    );
  const { threads, names } = await toThreadDTOs(actorId, access.role, rows);
  return {
    role: access.role,
    canComment: can({ role: access.role, ownerId: access.ownerId }, target, "comment"),
    names,
    threads,
  };
}

/** One thread by id, for a deep link or a refresh: the same access rules as the item it is on. */
export async function getThread(actorId: string, threadId: string): Promise<ThreadDTO> {
  const thread = await loadThread(threadId);
  const access = await requireAccess(
    actorId,
    thread.targetType as CommentTarget,
    thread.targetId,
    "read",
  );
  const { threads } = await toThreadDTOs(actorId, access.role, [thread]);
  return threads[0]!;
}

async function loadThread(threadId: string) {
  const [thread] = await db.select().from(commentThreads).where(eq(commentThreads.id, threadId));
  if (!thread) throw new AppError("NOT_FOUND");
  return thread;
}

// --- writing ---------------------------------------------------------------------------------------------------------

export async function createThread(
  actorId: string,
  input: {
    targetType: CommentTarget;
    targetId: string;
    anchorBlockId?: string | null;
    anchorQuote?: string | null;
    body: string;
  },
  now = new Date(),
): Promise<ThreadDTO> {
  const access = await requireAccess(actorId, input.targetType, input.targetId, "comment");
  await assertLive(input.targetType, input.targetId);
  const mentions = await checkMentions(input.targetType, input.targetId, input.body);
  await enforceLimits(actorId, input.targetType, input.targetId, now);

  const created = await db.transaction(async (tx) => {
    const [thread] = await tx
      .insert(commentThreads)
      .values({
        ownerId: access.ownerId,
        targetType: input.targetType,
        targetId: input.targetId,
        anchorBlockId: input.anchorBlockId ?? null,
        anchorQuote: input.anchorQuote ? clipQuote(input.anchorQuote) : null,
        createdBy: actorId,
        lastCommentAt: now,
      })
      .returning({ id: commentThreads.id });
    const [comment] = await tx
      .insert(comments)
      .values({ threadId: thread!.id, authorId: actorId, body: input.body, mentions })
      .returning({ id: comments.id });
    await emit(tx, {
      type: "comment.created",
      entity: { type: "comment", id: comment!.id },
      ownerId: access.ownerId,
      actorId,
      payload: {
        threadId: thread!.id,
        targetType: input.targetType,
        targetId: input.targetId,
        mentions,
      },
    });
    const mentioned = await notifyForComment(tx, {
      commentId: comment!.id,
      threadId: thread!.id,
      target: input.targetType,
      targetId: input.targetId,
      authorId: actorId,
      ownerId: access.ownerId,
      mentions,
    });
    return { id: thread!.id, commentId: comment!.id, mentioned };
  });
  await emailMentions(created.mentioned, {
    commentId: created.commentId,
    actorId,
    target: input.targetType,
    targetId: input.targetId,
  });
  return getThread(actorId, created.id);
}

export async function replyToThread(
  actorId: string,
  input: { threadId: string; body: string },
  now = new Date(),
): Promise<ThreadDTO> {
  const thread = await loadThread(input.threadId);
  const target = thread.targetType as CommentTarget;
  const access = await requireAccess(actorId, target, thread.targetId, "comment");
  await assertLive(target, thread.targetId);
  const mentions = await checkMentions(target, thread.targetId, input.body);
  await enforceLimits(actorId, target, thread.targetId, now);

  const created = await db.transaction(async (tx) => {
    const [comment] = await tx
      .insert(comments)
      .values({ threadId: thread.id, authorId: actorId, body: input.body, mentions })
      .returning({ id: comments.id });
    await emit(tx, {
      type: "comment.created",
      entity: { type: "comment", id: comment!.id },
      ownerId: access.ownerId,
      actorId,
      payload: { threadId: thread.id, targetType: target, targetId: thread.targetId, mentions },
    });
    await tx
      .update(commentThreads)
      .set({ lastCommentAt: now })
      .where(eq(commentThreads.id, thread.id));
    const mentioned = await notifyForComment(tx, {
      commentId: comment!.id,
      threadId: thread.id,
      target,
      targetId: thread.targetId,
      authorId: actorId,
      ownerId: access.ownerId,
      mentions,
    });
    return { commentId: comment!.id, mentioned };
  });
  await emailMentions(created.mentioned, {
    commentId: created.commentId,
    actorId,
    target,
    targetId: thread.targetId,
  });
  return getThread(actorId, thread.id);
}

async function loadComment(id: string) {
  const [row] = await db
    .select({ comment: comments, thread: commentThreads })
    .from(comments)
    .innerJoin(commentThreads, eq(commentThreads.id, comments.threadId))
    .where(eq(comments.id, id));
  if (!row) throw new AppError("NOT_FOUND");
  return row;
}

export async function editComment(
  actorId: string,
  input: { id: string; body: string },
  now = new Date(),
): Promise<ThreadDTO> {
  const { comment, thread } = await loadComment(input.id);
  const target = thread.targetType as CommentTarget;
  await requireAccess(actorId, target, thread.targetId, "comment");
  if (comment.authorId !== actorId || comment.deletedAt || comment.system)
    throw new AppError("UNAUTHORIZED", "You can only edit your own comments.");
  const mentions = await checkMentions(target, thread.targetId, input.body);
  await db
    .update(comments)
    .set({ body: input.body, mentions, editedAt: now })
    .where(eq(comments.id, comment.id));
  return getThread(actorId, thread.id);
}

/**
 * Deletes a comment (its author, or the item's owner). One with replies after it stays as "Comment deleted"; one with none is
 * removed, and a thread left with nothing goes with it. Returns the thread, or null when it is gone.
 */
export async function deleteComment(actorId: string, id: string): Promise<ThreadDTO | null> {
  const { comment, thread } = await loadComment(id);
  const target = thread.targetType as CommentTarget;
  const access = await resolveAccess(actorId, target, thread.targetId);
  if (access.role === null || !can(access, target, "read")) throw new AppError("NOT_FOUND");
  if (comment.system || (comment.authorId !== actorId && access.role !== "OWNER"))
    throw new AppError("UNAUTHORIZED", "You can only delete your own comments.");

  const [later] = await db
    .select({ n: count() })
    .from(comments)
    .where(
      and(
        eq(comments.threadId, thread.id),
        ne(comments.id, comment.id),
        gt(comments.createdAt, comment.createdAt),
      ),
    );
  if ((later?.n ?? 0) > 0) {
    await db
      .update(comments)
      .set({ deletedAt: new Date(), body: "[deleted]", mentions: [] })
      .where(eq(comments.id, comment.id));
  } else {
    await db.delete(comments).where(eq(comments.id, comment.id));
  }
  const [alive] = await db
    .select({ n: count() })
    .from(comments)
    .where(and(eq(comments.threadId, thread.id), isNull(comments.deletedAt)));
  if ((alive?.n ?? 0) === 0) {
    await db.delete(commentThreads).where(eq(commentThreads.id, thread.id));
    return null;
  }
  return getThread(actorId, thread.id);
}

async function setStatus(actorId: string, threadId: string, status: "OPEN" | "RESOLVED") {
  const thread = await loadThread(threadId);
  await requireAccess(actorId, thread.targetType as CommentTarget, thread.targetId, "comment");
  await db
    .update(commentThreads)
    .set(
      status === "RESOLVED"
        ? { status, resolvedBy: actorId, resolvedAt: new Date() }
        : { status, resolvedBy: null, resolvedAt: null },
    )
    .where(eq(commentThreads.id, thread.id));
  return getThread(actorId, thread.id);
}

export const resolveThread = (actorId: string, id: string) => setStatus(actorId, id, "RESOLVED");
export const reopenThread = (actorId: string, id: string) => setStatus(actorId, id, "OPEN");

/** People who can be mentioned on an item: those who may see it, not the person writing. */
export async function listMentionable(
  actorId: string,
  target: CommentTarget,
  id: string,
  query: string,
): Promise<MentionableDTO[]> {
  await requireAccess(actorId, target, id, "comment");
  const people = (await peopleWithAccess(target, id)).filter((p) => p.userId !== actorId);
  if (people.length === 0) return [];
  const rows = await db
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(
      inArray(
        user.id,
        people.map((p) => p.userId),
      ),
    )
    .orderBy(asc(user.name));
  const needle = query.trim().toLowerCase();
  return rows.filter((r) => r.name.toLowerCase().includes(needle)).slice(0, 8);
}

/**
 * "Create task" on a thread (feature 06 §4): a task titled from the first comment, in the item's project (the person needs
 * `create` there), linked to the note when it is the owner's, and a system reply that says so. Once per thread: a second call
 * returns the thread as it is.
 */
export async function createTaskFromThread(
  actorId: string,
  input: { threadId: string; title?: string },
): Promise<ThreadDTO> {
  const thread = await loadThread(input.threadId);
  const target = thread.targetType as CommentTarget;
  const access = await requireAccess(actorId, target, thread.targetId, "comment");
  await assertLive(target, thread.targetId);

  const rows = await db
    .select()
    .from(comments)
    .where(eq(comments.threadId, thread.id))
    .orderBy(asc(comments.createdAt), asc(comments.id));
  if (rows.some((c) => c.system?.startsWith("TASK_CREATED:"))) return getThread(actorId, thread.id);

  const [item] =
    target === "NOTE"
      ? await db
          .select({ projectId: notes.projectId })
          .from(notes)
          .where(eq(notes.id, thread.targetId))
      : await db
          .select({ projectId: tasks.projectId })
          .from(tasks)
          .where(eq(tasks.id, thread.targetId));
  const projectId = item?.projectId ?? null;
  const ownerId = await ownerForNew(actorId, projectId);

  const first = rows.find((c) => !c.deletedAt && !c.system);
  const names = Object.fromEntries(
    (
      await db
        .select({ id: user.id, name: user.name })
        .from(user)
        .where(inArray(user.id, first?.mentions.length ? first.mentions : [actorId]))
    ).map((p) => [p.id, p.name]),
  );
  const title = input.title ?? taskTitleFromComment(first?.body ?? "", names);
  const { defaultTaskPriority } = await getPreferences(actorId);
  const task = await createTask(
    ownerId,
    { title, ...(projectId ? { projectId } : {}) },
    { priority: defaultTaskPriority, createdBy: createdByFor(actorId, ownerId) },
  );
  // A task in the owner's workspace is linked to the note; one made in the person's own workspace cannot be (the note is not theirs).
  if (target === "NOTE" && ownerId === access.ownerId)
    await linkTaskNote(ownerId, task.id, thread.targetId);

  await db.transaction(async (tx) => {
    await tx.insert(comments).values({
      threadId: thread.id,
      authorId: actorId,
      body: "Task created",
      system: `TASK_CREATED:${task.id}`,
    });
    await tx
      .update(commentThreads)
      .set({ lastCommentAt: new Date() })
      .where(eq(commentThreads.id, thread.id));
  });
  return getThread(actorId, thread.id);
}
