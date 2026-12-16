import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.SHARING_ENABLED = "true";
});

import { and, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { commentThreads, comments, notes, projects, resourceGrants, tasks } from "@/db/schema";
import * as actions from "@/actions/comments";
import { mentionToken } from "@/lib/comments/rules";
import { actAs, createTestUser, errorOf, ok, type TestUser } from "./harness";

// V3 feature 06 slice A: threads and comments on tasks and notes, through the real actions and the real database.

let owner: TestUser, editor: TestUser, commenter: TestUser, viewer: TestUser, stranger: TestUser;
let projectId: string, taskId: string, noteId: string, privateTask: string;

const doc = { type: "doc" as const, content: [] };

beforeAll(async () => {
  owner = await createTestUser("cm-owner");
  editor = await createTestUser("cm-editor");
  commenter = await createTestUser("cm-commenter");
  viewer = await createTestUser("cm-viewer");
  stranger = await createTestUser("cm-stranger");
  const [p] = await db
    .insert(projects)
    .values({ userId: owner.id, name: "Shared" })
    .returning({ id: projects.id });
  projectId = p!.id;
  await db.insert(resourceGrants).values(
    (
      [
        [editor, "EDITOR"],
        [commenter, "COMMENTER"],
        [viewer, "VIEWER"],
      ] as const
    ).map(([u, role]) => ({
      resourceType: "PROJECT" as const,
      resourceId: projectId,
      ownerId: owner.id,
      granteeId: u.id,
      role,
    })),
  );
  const [t] = await db
    .insert(tasks)
    .values({ userId: owner.id, title: "Task", projectId, sortOrder: 0 })
    .returning({ id: tasks.id });
  taskId = t!.id;
  const [t2] = await db
    .insert(tasks)
    .values({ userId: owner.id, title: "Private", sortOrder: 1 })
    .returning({ id: tasks.id });
  privateTask = t2!.id;
  const [n] = await db
    .insert(notes)
    .values({ userId: owner.id, title: "Note", projectId, contentJson: doc })
    .returning({ id: notes.id });
  noteId = n!.id;
});

const start = (who: TestUser, over: Record<string, unknown> = {}) => {
  actAs(who);
  return actions.createThread({
    targetType: "TASK",
    targetId: taskId,
    body: "Looks good",
    ...over,
  });
};

describe("who may comment", () => {
  it("owner, editor and commenter can start a thread on a task; a viewer cannot; a stranger finds nothing", async () => {
    for (const who of [owner, editor, commenter]) {
      const t = ok(await start(who));
      expect(t.comments[0]?.author?.id).toBe(who.id);
      expect(t.status).toBe("OPEN");
    }
    expect(errorOf(await start(viewer)).code).toBe("UNAUTHORIZED");
    expect(errorOf(await start(stranger)).code).toBe("NOT_FOUND");
    // A task outside the shared project is invisible to the commenter.
    actAs(commenter);
    expect(
      errorOf(await actions.createThread({ targetType: "TASK", targetId: privateTask, body: "x" }))
        .code,
    ).toBe("NOT_FOUND");
  });

  it("a viewer can read the threads and cannot answer; a stranger cannot even list", async () => {
    actAs(viewer);
    const list = ok(await actions.listThreads({ targetType: "TASK", targetId: taskId }));
    expect(list.role).toBe("VIEWER");
    expect(list.canComment).toBe(false);
    expect(list.threads.length).toBeGreaterThan(0);
    expect(
      errorOf(await actions.replyToThread({ threadId: list.threads[0]!.id, body: "hi" })).code,
    ).toBe("UNAUTHORIZED");
    actAs(stranger);
    expect(errorOf(await actions.listThreads({ targetType: "TASK", targetId: taskId })).code).toBe(
      "NOT_FOUND",
    );
    expect(errorOf(await actions.getThread({ id: list.threads[0]!.id })).code).toBe("NOT_FOUND");
  });

  it("notes work the same way, and a journal entry cannot have comments", async () => {
    actAs(commenter);
    const t = ok(
      await actions.createThread({ targetType: "NOTE", targetId: noteId, body: "On the note" }),
    );
    expect(t.targetType).toBe("NOTE");
    const [j] = await db
      .insert(notes)
      .values({
        userId: owner.id,
        title: "j",
        journalDate: "2026-04-04",
        projectId,
        contentJson: doc,
      })
      .returning({ id: notes.id });
    actAs(owner);
    expect(
      errorOf(await actions.createThread({ targetType: "NOTE", targetId: j!.id, body: "x" })).code,
    ).toBe("VALIDATION_ERROR");
  });
});

describe("editing, deleting and resolving", () => {
  it("authors edit and delete only their own; the owner may delete any; anyone who can comment resolves and reopens", async () => {
    const t = ok(await start(editor, { body: "first" }));
    const c = t.comments[0]!;
    actAs(commenter);
    expect(errorOf(await actions.editComment({ id: c.id, body: "hijack" })).code).toBe(
      "UNAUTHORIZED",
    );
    expect(errorOf(await actions.deleteComment({ id: c.id })).code).toBe("UNAUTHORIZED");
    actAs(editor);
    const edited = ok(await actions.editComment({ id: c.id, body: "first, edited" }));
    expect(edited.comments[0]?.editedAt).not.toBeNull();

    actAs(commenter);
    const resolved = ok(await actions.resolveThread({ id: t.id }));
    expect(resolved.status).toBe("RESOLVED");
    expect(resolved.resolvedBy).toBe("cm-commenter");
    actAs(viewer);
    expect(errorOf(await actions.reopenThread({ id: t.id })).code).toBe("UNAUTHORIZED");
    actAs(editor);
    expect(ok(await actions.reopenThread({ id: t.id })).status).toBe("OPEN");

    actAs(owner);
    expect(ok(await actions.deleteComment({ id: c.id }))).toBeNull(); // the only comment: the thread goes too
  });

  it("a deleted comment with replies stays as 'Comment deleted'; one with none is removed", async () => {
    const t = ok(await start(editor, { body: "question" }));
    actAs(commenter);
    ok(await actions.replyToThread({ threadId: t.id, body: "answer" }));
    actAs(editor);
    const after = ok(await actions.deleteComment({ id: t.comments[0]!.id }));
    expect(after?.comments[0]).toMatchObject({ deleted: true, body: "" });
    expect(after?.comments).toHaveLength(2);
    // Deleting the reply (the last comment) removes it; the deleted first one goes with the empty thread.
    actAs(commenter);
    expect(ok(await actions.deleteComment({ id: after!.comments[1]!.id }))).toBeNull();
    expect(await db.select().from(commentThreads).where(eq(commentThreads.id, t.id))).toEqual([]);
  });
});

describe("mentions", () => {
  it("only people with access can be mentioned, and a mention never grants access", async () => {
    actAs(editor);
    const found = ok(
      await actions.listMentionable({ targetType: "TASK", targetId: taskId, query: "" }),
    );
    expect(found.map((p) => p.id).sort()).toEqual([commenter.id, owner.id, viewer.id].sort());
    expect(found.map((p) => p.id)).not.toContain(stranger.id);
    expect(found.map((p) => p.id)).not.toContain(editor.id);

    const bad = await actions.createThread({
      targetType: "TASK",
      targetId: taskId,
      body: `Hey ${mentionToken(stranger.id)}`,
    });
    expect(errorOf(bad).code).toBe("VALIDATION_ERROR");
    const good = ok(
      await actions.createThread({
        targetType: "TASK",
        targetId: taskId,
        body: `Hey ${mentionToken(owner.id)}`,
      }),
    );
    expect(good.names[owner.id]).toBe("cm-owner");
    const [row] = await db.select().from(comments).where(eq(comments.id, good.comments[0]!.id));
    expect(row?.mentions).toEqual([owner.id]);
    // The stranger still has no access.
    actAs(stranger);
    expect(errorOf(await actions.listThreads({ targetType: "TASK", targetId: taskId })).code).toBe(
      "NOT_FOUND",
    );
  });

  it("a viewer cannot ask for the mention list (they cannot comment)", async () => {
    actAs(viewer);
    expect(
      errorOf(await actions.listMentionable({ targetType: "TASK", targetId: taskId, query: "" }))
        .code,
    ).toBe("UNAUTHORIZED");
  });
});

describe("limits, Trash and deleted accounts", () => {
  it("limits comments per person per minute", async () => {
    const heavy = await createTestUser("cm-heavy");
    await db.insert(resourceGrants).values({
      resourceType: "PROJECT",
      resourceId: projectId,
      ownerId: owner.id,
      granteeId: heavy.id,
      role: "COMMENTER",
    });
    actAs(heavy);
    const t = ok(await actions.createThread({ targetType: "TASK", targetId: taskId, body: "1" }));
    let last: Awaited<ReturnType<typeof actions.replyToThread>> | undefined;
    for (let i = 0; i < 30; i++)
      last = await actions.replyToThread({ threadId: t.id, body: `r${i}` });
    expect(errorOf(last!).code).toBe("RATE_LIMITED");
  });

  it("a trashed item takes no new comments and reads as missing to collaborators; a restore brings them back", async () => {
    const [t] = await db
      .insert(tasks)
      .values({ userId: owner.id, title: "To trash", projectId, sortOrder: 2 })
      .returning({ id: tasks.id });
    actAs(editor);
    const thread = ok(
      await actions.createThread({ targetType: "TASK", targetId: t!.id, body: "before" }),
    );
    await db.update(tasks).set({ deletedAt: new Date() }).where(eq(tasks.id, t!.id));
    expect(errorOf(await actions.listThreads({ targetType: "TASK", targetId: t!.id })).code).toBe(
      "NOT_FOUND",
    );
    actAs(owner);
    expect(errorOf(await actions.replyToThread({ threadId: thread.id, body: "x" })).code).toBe(
      "NOT_FOUND",
    );
    await db.update(tasks).set({ deletedAt: null }).where(eq(tasks.id, t!.id));
    actAs(editor);
    expect(
      ok(await actions.listThreads({ targetType: "TASK", targetId: t!.id })).threads,
    ).toHaveLength(1);
  });

  it("a deleted author's comments stay, with no author", async () => {
    const gone = await createTestUser("cm-gone");
    await db.insert(resourceGrants).values({
      resourceType: "PROJECT",
      resourceId: projectId,
      ownerId: owner.id,
      granteeId: gone.id,
      role: "COMMENTER",
    });
    actAs(gone);
    const t = ok(
      await actions.createThread({ targetType: "TASK", targetId: taskId, body: "leaving" }),
    );
    const { user } = await import("@/db/schema");
    await db.delete(user).where(eq(user.id, gone.id));
    actAs(owner);
    const list = ok(await actions.listThreads({ targetType: "TASK", targetId: taskId }));
    const found = list.threads.find((x) => x.id === t.id)!;
    expect(found.comments[0]).toMatchObject({ author: null, body: "leaving" });
    expect(
      await db
        .select()
        .from(comments)
        .where(and(eq(comments.threadId, t.id))),
    ).toHaveLength(1);
  });
});

describe("deleting for good", () => {
  it("removes the threads of a note or a task with it, by any path", async () => {
    const [t] = await db
      .insert(tasks)
      .values({ userId: owner.id, title: "Doomed", projectId, sortOrder: 9 })
      .returning({ id: tasks.id });
    const [n] = await db
      .insert(notes)
      .values({ userId: owner.id, title: "Doomed note", projectId, contentJson: doc })
      .returning({ id: notes.id });
    actAs(editor);
    const a = ok(
      await actions.createThread({ targetType: "TASK", targetId: t!.id, body: "on the task" }),
    );
    const b = ok(
      await actions.createThread({ targetType: "NOTE", targetId: n!.id, body: "on the note" }),
    );
    await db.delete(tasks).where(eq(tasks.id, t!.id));
    await db.delete(notes).where(eq(notes.id, n!.id));
    expect(await db.select().from(commentThreads).where(eq(commentThreads.id, a.id))).toEqual([]);
    expect(await db.select().from(commentThreads).where(eq(commentThreads.id, b.id))).toEqual([]);
  });
});
