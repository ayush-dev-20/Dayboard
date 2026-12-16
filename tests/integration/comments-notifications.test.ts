import { beforeAll, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => {
  process.env.SHARING_ENABLED = "true";
  return {
    sent: [] as { to: string; subject: string; html: string; text: string; link: string }[],
  };
});
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  getEmailSender: () => ({
    send: async (m: (typeof hoisted.sent)[number]) => {
      hoisted.sent.push(m);
    },
  }),
}));

import { and, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { notifications, projects, resourceGrants, tasks, userPreferences } from "@/db/schema";
import * as actions from "@/actions/comments";
import * as sharing from "@/actions/sharing";
import { mentionToken } from "@/lib/comments/rules";
import { recipientsFor } from "@/modules/comments/notifications";
import { actAs, createTestUser, errorOf, ok, type TestUser } from "./harness";

// V3 feature 06 slice C: who is told about a comment, the list, the mention email, and "Create task".

let owner: TestUser, editor: TestUser, commenter: TestUser, other: TestUser;
let projectId: string, taskId: string;

beforeAll(async () => {
  owner = await createTestUser("cn-owner");
  editor = await createTestUser("cn-editor");
  commenter = await createTestUser("cn-commenter");
  other = await createTestUser("cn-other");
  const [p] = await db
    .insert(projects)
    .values({ userId: owner.id, name: "Shared project" })
    .returning({ id: projects.id });
  projectId = p!.id;
  await db.insert(resourceGrants).values(
    (
      [
        [editor, "EDITOR"],
        [commenter, "COMMENTER"],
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
    .values({ userId: owner.id, title: "Secret task title", projectId, sortOrder: 0 })
    .returning({ id: tasks.id });
  taskId = t!.id;
});

const mine = (u: TestUser) => db.select().from(notifications).where(eq(notifications.userId, u.id));

describe("who is told", () => {
  const A = "a",
    B = "b",
    C = "c";
  it("gives each person one notification, the strongest kind, never to the author, only to people with access", () => {
    const r = recipientsFor({
      authorId: A,
      mentions: [B],
      threadPeople: [A, B, C],
      ownerId: C,
      withAccess: new Set([A, B, C]),
    });
    expect(r.get(B)).toBe("COMMENT_MENTION");
    expect(r.get(C)).toBe("COMMENT_REPLY");
    expect(r.has(A)).toBe(false);
    const gone = recipientsFor({
      authorId: A,
      mentions: [B],
      threadPeople: [],
      ownerId: C,
      withAccess: new Set([A, C]),
    });
    expect(gone.has(B)).toBe(false);
    expect(gone.get(C)).toBe("COMMENT_ON_YOUR_ITEM");
  });
});

describe("notifications from comments", () => {
  it("a comment tells the owner, a mention tells the mentioned person once, and nobody is told of their own", async () => {
    actAs(editor);
    const t = ok(
      await actions.createThread({
        targetType: "TASK",
        targetId: taskId,
        body: `Hi ${mentionToken(commenter.id)}, look`,
      }),
    );
    expect((await mine(editor)).length).toBe(0);
    expect((await mine(owner)).map((n) => n.kind)).toEqual(["COMMENT_ON_YOUR_ITEM"]);
    expect((await mine(commenter)).map((n) => n.kind)).toEqual(["COMMENT_MENTION"]);
    expect((await mine(other)).length).toBe(0);

    // A reply by the owner tells the people who wrote in the thread (the editor); someone only mentioned is not "in" it yet.
    actAs(owner);
    ok(await actions.replyToThread({ threadId: t.id, body: "Thanks" }));
    expect((await mine(editor)).map((n) => n.kind)).toEqual(["COMMENT_REPLY"]);
    expect((await mine(commenter)).map((n) => n.kind)).toEqual(["COMMENT_MENTION"]);
  });

  it("the list names the actor and the item, no text; it marks read; the bell count follows", async () => {
    actAs(commenter);
    const list = ok(await actions.listNotifications());
    const mention = list.find((n) => n.kind === "COMMENT_MENTION")!;
    expect(mention).toMatchObject({
      actorName: "cn-editor",
      title: "Secret task title",
      available: true,
      read: false,
    });
    expect(mention.href).toContain(`/tasks/${taskId}?comment=`);
    expect(JSON.stringify(list)).not.toContain("look");
    const count = async () => {
      const [{ countUnread }, { db: _db }] = await Promise.all([
        import("@/modules/comments/notifications"),
        import("@/db/client"),
      ]);
      void _db;
      return countUnread(commenter.id);
    };
    expect(await count()).toBe(1);
    ok(await actions.markNotificationsRead({ ids: [mention.id] }));
    ok(await actions.markNotificationsRead({ all: true }));
    expect(await count()).toBe(0);
    // Someone else's id is ignored.
    actAs(other);
    ok(await actions.markNotificationsRead({ ids: [mention.id] }));
    const [row] = await db.select().from(notifications).where(eq(notifications.id, mention.id));
    expect(row?.readAt).not.toBeNull(); // it was read by its owner, not by the stranger's call
  });

  it("a person whose access ended sees 'No longer available' and no link", async () => {
    const gone = await createTestUser("cn-gone");
    await db.insert(resourceGrants).values({
      resourceType: "PROJECT",
      resourceId: projectId,
      ownerId: owner.id,
      granteeId: gone.id,
      role: "COMMENTER",
    });
    actAs(owner);
    ok(
      await actions.createThread({
        targetType: "TASK",
        targetId: taskId,
        body: `Hello ${mentionToken(gone.id)}`,
      }),
    );
    await db.delete(resourceGrants).where(eq(resourceGrants.granteeId, gone.id));
    actAs(gone);
    const list = ok(await actions.listNotifications());
    const n = list.find((x) => x.kind === "COMMENT_MENTION")!;
    expect(n).toMatchObject({ available: false, title: null, href: null });
  });

  it("sharing events reach the list: a role change and a removal, with no title", async () => {
    const guest = await createTestUser("cn-guest");
    actAs(owner);
    ok(
      await sharing.inviteToShare({
        type: "PROJECT",
        id: projectId,
        email: guest.email,
        role: "VIEWER",
      }),
    );
    actAs(guest);
    const invite = ok(await actions.listNotifications()).find((n) => n.kind === "SHARE_INVITE")!;
    expect(invite).toMatchObject({ available: true, href: "/shared", title: null });
    const pending = ok(await sharing.listSharedWithMe()).invitations[0]!;
    ok(await sharing.acceptInvitation({ id: pending.id }));
    actAs(owner);
    const [grant] = await db
      .select()
      .from(resourceGrants)
      .where(and(eq(resourceGrants.granteeId, guest.id)));
    ok(await sharing.changeShareRole({ grantId: grant!.id, role: "EDITOR" }));
    ok(await sharing.removeShare({ grantId: grant!.id }));
    actAs(guest);
    const kinds = ok(await actions.listNotifications()).map((n) => n.kind);
    expect(kinds).toEqual(
      expect.arrayContaining(["SHARE_INVITE", "SHARE_ROLE_CHANGED", "SHARE_REMOVED"]),
    );
    const removed = ok(await actions.listNotifications()).find((n) => n.kind === "SHARE_REMOVED")!;
    expect(removed.available).toBe(false);
  });
});

describe("the mention email", () => {
  it("is off by default, and when on names the person and the kind only, once per ten minutes", async () => {
    const fan = await createTestUser("cn-fan");
    await db.insert(resourceGrants).values({
      resourceType: "PROJECT",
      resourceId: projectId,
      ownerId: owner.id,
      granteeId: fan.id,
      role: "COMMENTER",
    });
    actAs(owner);
    const before = hoisted.sent.length;
    ok(
      await actions.createThread({
        targetType: "TASK",
        targetId: taskId,
        body: `Off ${mentionToken(fan.id)}`,
      }),
    );
    expect(hoisted.sent.length).toBe(before);

    await db
      .update(userPreferences)
      .set({ emailOnMention: true })
      .where(eq(userPreferences.userId, fan.id));
    ok(
      await actions.createThread({
        targetType: "TASK",
        targetId: taskId,
        body: `On ${mentionToken(fan.id)} private words`,
      }),
    );
    expect(hoisted.sent.length).toBe(before + 1);
    const mail = hoisted.sent.at(-1)!;
    expect(mail.to).toBe(fan.email);
    const all = `${mail.subject} ${mail.html} ${mail.text}`;
    expect(all).toContain("cn-owner");
    expect(all).not.toContain("private words");
    expect(all).not.toContain("Secret task title");
    expect(mail.link).toContain(`/tasks/${taskId}?comment=`);

    // A second mention inside ten minutes reaches the list only.
    ok(
      await actions.createThread({
        targetType: "TASK",
        targetId: taskId,
        body: `Again ${mentionToken(fan.id)}`,
      }),
    );
    expect(hoisted.sent.length).toBe(before + 1);
    expect(
      (await mine(fan)).filter((n) => n.kind === "COMMENT_MENTION").length,
    ).toBeGreaterThanOrEqual(3);
  });
});

describe("Create task from a thread", () => {
  it("makes a task in the project, once, and says so in the thread; a viewer cannot", async () => {
    actAs(commenter);
    const t = ok(
      await actions.createThread({
        targetType: "TASK",
        targetId: taskId,
        body: "Please follow up on the budget",
      }),
    );
    // A commenter cannot create items in the project, so they cannot turn a thread into a task (feature 06 §4).
    expect(errorOf(await actions.createTaskFromThread({ threadId: t.id })).code).toBe(
      "UNAUTHORIZED",
    );

    actAs(editor);
    const made = ok(await actions.createTaskFromThread({ threadId: t.id }));
    const system = made.comments.find((c) => c.system)!;
    expect(system.system?.kind).toBe("TASK_CREATED");
    const [row] = await db.select().from(tasks).where(eq(tasks.id, system.system!.taskId));
    expect(row).toMatchObject({
      title: "Please follow up on the budget",
      projectId,
      userId: owner.id,
      createdByUserId: editor.id,
    });
    // A second call changes nothing.
    const again = ok(await actions.createTaskFromThread({ threadId: t.id }));
    expect(again.comments.filter((c) => c.system)).toHaveLength(1);

    const viewer = await createTestUser("cn-viewer");
    await db.insert(resourceGrants).values({
      resourceType: "PROJECT",
      resourceId: projectId,
      ownerId: owner.id,
      granteeId: viewer.id,
      role: "VIEWER",
    });
    actAs(viewer);
    expect(errorOf(await actions.createTaskFromThread({ threadId: t.id })).code).toBe(
      "UNAUTHORIZED",
    );
  });
});
