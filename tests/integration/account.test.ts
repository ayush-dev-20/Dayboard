import { and, eq, sql as raw } from "drizzle-orm";
import { strFromU8, unzipSync } from "fflate";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.SHARING_ENABLED = "true";
});

import * as account from "@/actions/account";
import * as settings from "@/actions/settings";
import { createNote } from "@/actions/notes";
import { GET as download } from "@/app/api/account/export/[id]/route";
import { db } from "@/db/client";
import { auth } from "@/lib/auth";
import {
  attachments,
  canvases,
  commentThreads,
  comments,
  dataExports,
  deletionLedger,
  devices,
  inboxItems,
  invitations,
  notes,
  pendingDeletions,
  projects,
  resourceGrants,
  securityEvents,
  session,
  sessionDevices,
  tags,
  tasks,
  todos,
  user,
  verification,
} from "@/db/schema";
import { mentionToken } from "@/lib/comments/rules";
import { uuidv7 } from "@/lib/ids";
import { getStorage } from "@/lib/storage";
import { createExportKey, userPrefixes } from "@/lib/storage/keys";
import { cancelDeletion, requestDeletion, runDueDeletions } from "@/modules/account/deletion";
import * as deviceService from "@/modules/account/devices";
import { claimDownload, pruneExports, requestExport, runExport } from "@/modules/account/export";
import {
  listSecurityEvents,
  pruneSecurityEvents,
  recordSecurityEvent,
} from "@/modules/account/security";
import { actAs, createTestUser, errorOf, ok, type TestUser } from "./harness";

// V3 feature 12 against the real database and the in-memory file store: devices, security events, the data export and
// account deletion. The point of most of these is what one person can never see, take or leave behind.

const DAY = 86_400_000;
const SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const storage = () => getStorage()!;
const later = (ms: number) => new Date(Date.now() + ms);

async function addSession(person: TestUser, id = uuidv7()) {
  await db.insert(session).values({
    id,
    userId: person.id,
    token: `tok-${id}`,
    expiresAt: later(30 * DAY),
    userAgent: SAFARI,
  });
  return id;
}

async function makePerson(label: string) {
  const person = await createTestUser(label);
  person.sessionId = await addSession(person);
  return person;
}

describe("devices", () => {
  let me: TestUser, other: TestUser;
  const phone = uuidv7();
  beforeAll(async () => {
    me = await makePerson("dev-me");
    other = await makePerson("dev-other");
  });

  it("links a session to a device, and another person's use of the same id is their own row", async () => {
    actAs(me);
    expect(ok(await account.registerDevice({ deviceId: phone })).status).toBe("ok");
    actAs(other);
    expect(ok(await account.registerDevice({ deviceId: phone })).status).toBe("ok");
    ok(await account.renameDevice({ deviceId: phone, name: "Theirs" }));

    const mine = await deviceService.listDevices(me.id, me.sessionId);
    expect(mine.devices).toHaveLength(1);
    expect(mine.devices[0]).toMatchObject({ id: phone, current: true, sessionCount: 1 });
    expect(mine.devices[0]!.name).not.toBe("Theirs");
    expect(mine.unknown).toHaveLength(0);
    expect(await db.select().from(devices).where(eq(devices.id, phone))).toHaveLength(2);
  });

  it("never reaches another person's device", async () => {
    const theirs = uuidv7();
    await deviceService.registerDevice(other.id, other.sessionId, theirs, SAFARI);
    actAs(me);
    for (const result of [
      await account.renameDevice({ deviceId: theirs, name: "Mine now" }),
      await account.signOutDevice({ deviceId: theirs }),
      await account.removeDevice({ deviceId: theirs }),
      await account.forgetDevice({ deviceId: theirs }),
      await account.turnOffDeviceNotifications({ deviceId: theirs }),
    ]) {
      expect(errorOf(result).code).toBe("NOT_FOUND");
    }
    expect(await deviceService.listDevices(me.id, me.sessionId)).not.toHaveProperty(
      "devices.0.id",
      theirs,
    );
  });

  it("gives the tokens of a device's other sessions, never the current one", async () => {
    const second = await addSession(me);
    await deviceService.registerDevice(me.id, second, phone, SAFARI);
    const tokens = await deviceService.deviceSessionTokens(me.id, phone, me.sessionId);
    expect(tokens).toEqual([`tok-${second}`]);
    await db.delete(session).where(eq(session.id, second));
    // The link goes with its session.
    expect(
      await db.select().from(sessionDevices).where(eq(sessionDevices.sessionId, second)),
    ).toHaveLength(0);
  });

  it("removing a device needs a recent sign-in, never applies to this one, and it then answers revoked", async () => {
    const laptop = uuidv7();
    await db.insert(devices).values({ id: laptop, userId: me.id, name: "Laptop", platform: "Mac" });
    actAs(me);
    expect(errorOf(await account.removeDevice({ deviceId: phone })).code).toBe("CONFLICT");
    actAs({ ...me, sessionCreatedAt: new Date(Date.now() - DAY) });
    expect(errorOf(await account.removeDevice({ deviceId: laptop })).code).toBe("UNAUTHENTICATED");
    actAs(me);
    ok(await account.removeDevice({ deviceId: laptop }));
    expect(ok(await account.registerDevice({ deviceId: laptop })).status).toBe("revoked");
    const list = await deviceService.listDevices(me.id, me.sessionId);
    expect(list.devices.map((d) => d.id)).toEqual([phone]);
  });

  it("forgets only a device that is signed out, and limits renames", async () => {
    actAs(me);
    expect(errorOf(await account.forgetDevice({ deviceId: phone })).code).toBe("CONFLICT");
    await db
      .update(devices)
      .set({ renameWindowAt: new Date(), renameCount: 30 })
      .where(and(eq(devices.userId, me.id), eq(devices.id, phone)));
    expect(errorOf(await account.renameDevice({ deviceId: phone, name: "Again" })).code).toBe(
      "RATE_LIMITED",
    );
    expect(errorOf(await account.renameDevice({ deviceId: phone, name: "  " })).code).toBe(
      "VALIDATION_ERROR",
    );
  });

  it("asks for a recent sign-in before changing the email or password", async () => {
    actAs({ ...me, sessionCreatedAt: new Date(Date.now() - DAY) });
    expect(errorOf(await settings.changeEmail({ newEmail: "new@example.com" })).code).toBe(
      "UNAUTHENTICATED",
    );
    expect(
      errorOf(
        await settings.changePassword({
          currentPassword: "old-password-123",
          newPassword: "new-password-123",
        }),
      ).code,
    ).toBe("UNAUTHENTICATED");
  });
});

describe("security events", () => {
  it("hold no address in full, are the person's own, and are dropped after 90 days", async () => {
    const me = await makePerson("sec-me");
    const other = await makePerson("sec-other");
    await recordSecurityEvent(me.id, "SIGN_IN", { userAgent: SAFARI, ipAddress: "203.0.113.77" });
    await recordSecurityEvent(other.id, "SIGN_IN", { userAgent: SAFARI, ipAddress: "10.1.2.3" });
    const [event, ...rest] = await listSecurityEvents(me.id);
    expect(rest).toHaveLength(0);
    expect(event).toMatchObject({ deviceLabel: "Safari on iPhone", ipPrefix: "203.0.113.0" });
    const stored = JSON.stringify(
      await db.select().from(securityEvents).where(eq(securityEvents.userId, me.id)),
    );
    expect(stored).not.toContain("203.0.113.77");
    expect(stored).not.toContain("Mozilla");
    expect(stored).not.toContain(me.email);

    await db
      .update(securityEvents)
      .set({ createdAt: new Date(Date.now() - 91 * DAY) })
      .where(eq(securityEvents.userId, me.id));
    await pruneSecurityEvents();
    expect(await listSecurityEvents(me.id)).toHaveLength(0);
    expect(await listSecurityEvents(other.id)).toHaveLength(1);
  });
});

describe("the sign-in hooks", () => {
  it("record a sign-in by the real auth, without the address or the email", async () => {
    const email = `hook-${uuidv7().slice(-12)}@integration.test`;
    const password = "a-long-password-123";
    const headers = new Headers({ "user-agent": SAFARI, "x-forwarded-for": "198.51.100.9" });
    const made = await auth.api.signUpEmail({ body: { email, password, name: "Hook" }, headers });
    try {
      await auth.api.signInEmail({ body: { email, password }, headers });
      const events = await listSecurityEvents(made.user.id);
      expect(events.map((e) => e.kind)).toContain("SIGN_IN");
      expect(events[0]).toMatchObject({
        deviceLabel: "Safari on iPhone",
        ipPrefix: "198.51.100.0",
      });
      expect(JSON.stringify(events)).not.toContain("@");
    } finally {
      await db.delete(user).where(eq(user.id, made.user.id));
    }
  });

  it("keeps Better Auth's own delete-user endpoint off, even for a fresh session", async () => {
    const email = `del-api-${uuidv7().slice(-12)}@integration.test`;
    const origin = "http://localhost:3000";
    const post = (path: string, body: unknown, cookie = "") =>
      auth.handler(
        new Request(`${origin}/api/auth${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin, cookie },
          body: JSON.stringify(body),
        }),
      );
    const signUp = await post("/sign-up/email", {
      email,
      password: "a-long-password-123",
      name: "Keep",
    });
    const cookie = signUp.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    try {
      const res = await post("/delete-user", {}, cookie);
      expect(res.status).toBe(404);
      expect(await db.select().from(user).where(eq(user.email, email))).toHaveLength(1);
    } finally {
      await db.delete(user).where(eq(user.email, email));
    }
  });
});

const doc = (text: string) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

async function unzip(userId: string, exportId: string) {
  const [row] = await db
    .select()
    .from(dataExports)
    .where(and(eq(dataExports.id, exportId), eq(dataExports.userId, userId)));
  const file = await storage().read(row!.objectKey!, 50_000_000);
  const entries = unzipSync(file!.bytes);
  return {
    row: row!,
    entries,
    all: Object.values(entries)
      .map((b) => strFromU8(b))
      .join("\n"),
  };
}

describe("data export", () => {
  let me: TestUser, other: TestUser, exportId: string;
  beforeAll(async () => {
    me = await makePerson("exp-me");
    other = await makePerson("exp-other");
    const [project] = await db
      .insert(projects)
      .values({ userId: me.id, name: "Garden" })
      .returning({ id: projects.id });
    await db.insert(notes).values([
      {
        userId: me.id,
        title: "../Plan",
        projectId: project!.id,
        contentJson: doc("MINE-note-body"),
      },
      {
        userId: me.id,
        title: "Day",
        journalDate: "2026-12-01",
        contentJson: doc("MINE-journal"),
      },
      { userId: me.id, title: "Gone", contentJson: doc("MINE-trashed"), deletedAt: new Date() },
    ]);
    await db.insert(tasks).values({ userId: me.id, title: "MINE-task", sortOrder: 0 });
    await db.insert(todos).values({ userId: me.id, title: "MINE-todo", sortOrder: 0 });
    await db
      .insert(canvases)
      .values({ userId: me.id, title: "Board", sceneJson: { elements: [] } as never });
    const fileKey = `u/${me.id}/attachments/${uuidv7()}/${"a".repeat(32)}`;
    await storage().put(fileKey, new TextEncoder().encode("MINE-file-bytes"), "text/plain");
    await db.insert(attachments).values({
      userId: me.id,
      ownerType: "PROJECT",
      ownerId: project!.id,
      storageKey: fileKey,
      originalName: "list.txt",
      mimeType: "text/plain",
      sizeBytes: 15,
      status: "READY",
    });

    // Another person's things, one of them shared with me and commented on by both of us.
    const [shared] = await db
      .insert(projects)
      .values({ userId: other.id, name: "THEIRS-project" })
      .returning({ id: projects.id });
    await db.insert(resourceGrants).values({
      resourceType: "PROJECT",
      resourceId: shared!.id,
      ownerId: other.id,
      granteeId: me.id,
      role: "EDITOR",
    });
    const [theirNote] = await db
      .insert(notes)
      .values({
        userId: other.id,
        title: "THEIRS-note",
        projectId: shared!.id,
        contentJson: doc("THEIRS-body"),
      })
      .returning({ id: notes.id });
    const [thread] = await db
      .insert(commentThreads)
      .values({ ownerId: other.id, targetType: "NOTE", targetId: theirNote!.id, createdBy: me.id })
      .returning({ id: commentThreads.id });
    await db.insert(comments).values([
      { threadId: thread!.id, authorId: me.id, body: `MINE-comment ${mentionToken(other.id)}` },
      { threadId: thread!.id, authorId: other.id, body: "THEIRS-comment" },
    ]);
    await addSession(me);
  });

  it("holds the person's own things and nothing of anyone else's", async () => {
    actAs(me);
    ok(await account.startExport());
    const [row] = await db.select().from(dataExports).where(eq(dataExports.userId, me.id));
    exportId = row!.id;
    await runExport(me.id, exportId);

    const { entries, all, row: ready } = await unzip(me.id, exportId);
    expect(ready.status).toBe("READY");
    expect(ready.expiresAt!.getTime() - ready.readyAt!.getTime()).toBe(DAY);
    const paths = Object.keys(entries);
    expect(paths).toContain("journal/2026-12-01.md");
    expect(paths.filter((p) => p.startsWith("notes/"))).toHaveLength(2);
    expect(paths.every((p) => !p.includes(".."))).toBe(true);
    expect(paths).toContain("files/list.txt");
    expect(paths.some((p) => p.endsWith(".excalidraw"))).toBe(true);
    for (const mine of [
      "MINE-note-body",
      "MINE-journal",
      "MINE-trashed",
      "MINE-task",
      "MINE-todo",
    ]) {
      expect(all).toContain(mine);
    }
    expect(all).toContain("MINE-file-bytes");
    expect(all).toContain("MINE-comment");
    expect(all).not.toContain("THEIRS");
    expect(all).not.toContain(other.id);
    expect(all).not.toContain("tok-");
  });

  it("can be downloaded only by its owner, while it lasts", async () => {
    actAs(me);
    const ask = () =>
      download(new Request("http://localhost/x"), { params: Promise.resolve({ id: exportId }) });
    const res = await ask();
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBeTruthy();

    actAs(other);
    expect((await ask()).status).toBe(404);
    actAs(null);
    expect((await ask()).status).toBe(401);
    await expect(
      claimDownload(me.id, exportId, { userAgent: null, ipAddress: null }, later(2 * DAY)),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const kinds = (await listSecurityEvents(me.id)).map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["EXPORT_REQUESTED", "EXPORT_DOWNLOADED"]));
  });

  it("is limited to one a day, and a failed one can be tried again", async () => {
    await expect(requestExport(me.id)).rejects.toMatchObject({ code: "RATE_LIMITED" });

    const next = await requestExport(other.id);
    const spy = vi.spyOn(storage(), "put").mockRejectedValueOnce(new Error("disk full"));
    await expect(runExport(other.id, next)).rejects.toThrow("disk full");
    spy.mockRestore();
    const [failed] = await db.select().from(dataExports).where(eq(dataExports.id, next));
    expect(failed).toMatchObject({ status: "FAILED", objectKey: null });
    // Someone else's id does nothing.
    await runExport(me.id, next);
    await expect(requestExport(other.id)).resolves.toBeTruthy();
  });

  it("asks for a recent sign-in", async () => {
    actAs({ ...me, sessionCreatedAt: new Date(Date.now() - DAY) });
    expect(errorOf(await account.startExport()).code).toBe("UNAUTHENTICATED");
  });

  it("is removed, file and row, after its day", async () => {
    const [row] = await db.select().from(dataExports).where(eq(dataExports.id, exportId));
    await pruneExports(later(2 * DAY));
    expect(await storage().head(row!.objectKey!)).toBeNull();
    expect(await db.select().from(dataExports).where(eq(dataExports.id, exportId))).toHaveLength(0);
  });
});

/** Every table that mentions any of these anywhere in a row. */
async function tablesMentioning(...needles: string[]): Promise<string[]> {
  const tables = await db.execute(
    raw`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`,
  );
  const found: string[] = [];
  for (const { table_name: name } of tables as unknown as { table_name: string }[]) {
    for (const needle of needles) {
      const [hit] = (await db.execute(
        raw`select count(*)::int as n from ${raw.identifier(name)} t where strpos(t::text, ${needle}) > 0`,
      )) as unknown as { n: number }[];
      if (hit!.n > 0) found.push(name);
    }
  }
  return [...new Set(found)].sort();
}

describe("account deletion", () => {
  let me: TestUser, friend: TestUser, projectId: string, friendThread: string, fileKeys: string[];

  beforeAll(async () => {
    me = await makePerson("del-me");
    friend = await makePerson("del-friend");
    actAs(me);
    ok(await createNote({ title: "Mine" }));
    const [project] = await db
      .insert(projects)
      .values({ userId: me.id, name: "Shared by me" })
      .returning({ id: projects.id });
    projectId = project!.id;
    await db.insert(resourceGrants).values({
      resourceType: "PROJECT",
      resourceId: projectId,
      ownerId: me.id,
      granteeId: friend.id,
      role: "EDITOR",
    });
    await db.insert(tasks).values({ userId: me.id, title: "t", projectId, sortOrder: 0 });
    await db.insert(todos).values({ userId: me.id, title: "t", sortOrder: 0 });
    await db.insert(tags).values({ userId: me.id, name: "x", normalizedName: "x" });
    await db.insert(inboxItems).values({ userId: me.id, text: "x" });
    await db
      .insert(canvases)
      .values({ userId: me.id, title: "c", sceneJson: { elements: [] } as never });
    await deviceService.registerDevice(me.id, me.sessionId, uuidv7(), SAFARI);
    await recordSecurityEvent(me.id, "SIGN_IN", { userAgent: SAFARI });

    // A comment of mine on the friend's note, and one of theirs that mentions me.
    const [friendNote] = await db
      .insert(notes)
      .values({ userId: friend.id, title: "Theirs", contentJson: doc("x") })
      .returning({ id: notes.id });
    const [thread] = await db
      .insert(commentThreads)
      .values({
        ownerId: friend.id,
        targetType: "NOTE",
        targetId: friendNote!.id,
        createdBy: me.id,
      })
      .returning({ id: commentThreads.id });
    friendThread = thread!.id;
    await db.insert(comments).values([
      { threadId: friendThread, authorId: me.id, body: "My contribution" },
      {
        threadId: friendThread,
        authorId: friend.id,
        body: `Thanks ${mentionToken(me.id)}`,
        mentions: [me.id],
      },
    ]);
    await db.insert(invitations).values({
      resourceType: "NOTE",
      resourceId: friendNote!.id,
      ownerId: friend.id,
      inviteeEmail: me.email.toLowerCase(),
      role: "VIEWER",
      tokenHash: uuidv7(),
      expiresAt: later(DAY),
    });
    await db.insert(verification).values([
      { identifier: "reset-password:abc", value: me.id, expiresAt: later(DAY) },
      { identifier: "magic", value: JSON.stringify({ email: me.email }), expiresAt: later(DAY) },
    ]);

    // Files: one a row names, one no row names (an upload that never finished), and an export.
    const named = `u/${me.id}/attachments/${uuidv7()}/${"b".repeat(32)}`;
    const orphan = `u/${me.id}/attachments/${uuidv7()}/${"c".repeat(32)}`;
    const exported = createExportKey(me.id, uuidv7());
    fileKeys = [named, orphan, exported];
    for (const key of fileKeys) await storage().put(key, new Uint8Array([1]), "text/plain");
    await db.insert(attachments).values({
      userId: me.id,
      ownerType: "PROJECT",
      ownerId: projectId,
      storageKey: named,
      originalName: "a.txt",
      mimeType: "text/plain",
      sizeBytes: 1,
      status: "READY",
    });
  });

  it("asking signs the person out everywhere and keeps everything for seven days", async () => {
    actAs(me);
    ok(await settings.deleteAccount({ confirmation: "DELETE" }));
    expect(await db.select().from(session).where(eq(session.userId, me.id))).toHaveLength(0);
    const [pending] = await db
      .select()
      .from(pendingDeletions)
      .where(eq(pendingDeletions.userId, me.id));
    expect(pending!.executeAfter.getTime() - pending!.requestedAt.getTime()).toBe(7 * DAY);

    expect((await runDueDeletions(later(6 * DAY))).deleted).toBe(0);
    expect(await db.select().from(user).where(eq(user.id, me.id))).toHaveLength(1);
  });

  it("can be cancelled during the seven days, and then nothing happens", async () => {
    await cancelDeletion(me.id, { userAgent: null, ipAddress: null });
    await runDueDeletions(later(30 * DAY));
    expect(await db.select().from(user).where(eq(user.id, me.id))).toHaveLength(1);
    await expect(cancelDeletion(me.id, { userAgent: null, ipAddress: null })).rejects.toMatchObject(
      { code: "CONFLICT" },
    );
  });

  it("asking again keeps the first date, and is limited to three a day", async () => {
    const first = await requestDeletion(me.id, { userAgent: null, ipAddress: null });
    const second = await requestDeletion(
      me.id,
      { userAgent: null, ipAddress: null },
      later(DAY / 24),
    );
    expect(second.getTime()).toBe(first.getTime());
    await expect(
      requestDeletion(me.id, { userAgent: null, ipAddress: null }),
    ).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });

  it("is finished later when a file can't be removed, and can then no longer be cancelled", async () => {
    const spy = vi.spyOn(storage(), "delete").mockRejectedValue(new Error("unreachable"));
    expect(await runDueDeletions(later(8 * DAY))).toMatchObject({ deleted: 0, failed: 1 });
    spy.mockRestore();
    expect(await db.select().from(user).where(eq(user.id, me.id))).toHaveLength(1);
    await expect(cancelDeletion(me.id, { userAgent: null, ipAddress: null })).rejects.toMatchObject(
      { code: "CONFLICT" },
    );
  });

  it("then leaves nothing of them in any table or in storage, and keeps others' things", async () => {
    const ledger = (await db.select().from(deletionLedger)).length;
    expect(await runDueDeletions(later(8 * DAY))).toMatchObject({ deleted: 1, failed: 0 });

    expect(await tablesMentioning(me.id, me.email)).toEqual([]);
    for (const prefix of userPrefixes(me.id)) expect(await storage().list(prefix)).toEqual([]);
    for (const key of fileKeys) expect(await storage().head(key)).toBeNull();

    // What was shared by them is gone; what they wrote on others' things stays, unsigned.
    expect(await db.select().from(projects).where(eq(projects.id, projectId))).toHaveLength(0);
    const kept = await db
      .select({ author: comments.authorId, body: comments.body, mentions: comments.mentions })
      .from(comments)
      .where(eq(comments.threadId, friendThread));
    expect(kept).toEqual(
      expect.arrayContaining([
        { author: null, body: "My contribution", mentions: [] },
        { author: friend.id, body: "Thanks Former member", mentions: [] },
      ]),
    );

    const rows = await db.select().from(deletionLedger);
    expect(rows).toHaveLength(ledger + 1);
    expect(Object.keys(rows[0]!).sort()).toEqual(["deletedAt", "id", "reason"]);

    // Running it again finds nothing to do.
    expect(await runDueDeletions(later(9 * DAY))).toEqual({ deleted: 0, failed: 0 });
    expect(await db.select().from(deletionLedger)).toHaveLength(ledger + 1);
  });

  it("every user_id column in the database goes with the account", async () => {
    const rows = (await db.execute(raw`
      select c.table_name
      from information_schema.columns c
      where c.table_schema = 'public' and c.column_name = 'user_id'
        and not exists (
          select 1 from pg_constraint k
          join pg_attribute a on a.attrelid = k.conrelid and a.attnum = any(k.conkey)
          where k.contype = 'f' and k.confdeltype = 'c' and k.confrelid = 'public."user"'::regclass
            and k.conrelid = ('public.' || quote_ident(c.table_name))::regclass and a.attname = 'user_id'
        )
    `)) as unknown as { table_name: string }[];
    expect(rows.map((r) => r.table_name)).toEqual([]);
  });
});
