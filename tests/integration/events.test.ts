import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => {
  process.env.SHARING_ENABLED = "true";
  return { sent: [] as { link: string }[] };
});
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  getEmailSender: () => ({
    send: async (m: { link: string }) => {
      hoisted.sent.push(m);
    },
  }),
}));

import * as commentActions from "@/actions/comments";
import * as sharing from "@/actions/sharing";
import * as taskActions from "@/actions/tasks";
import * as templateActions from "@/actions/templates";
import { db } from "@/db/client";
import { createJournalEntry } from "@/db/mutations/journal";
import { createSubNote } from "@/db/mutations/note-tree";
import {
  createNote,
  projectNoteFromLive,
  saveNoteContent,
  saveNoteTitle,
} from "@/db/mutations/notes";
import { createProject } from "@/db/mutations/projects";
import * as taskMutations from "@/db/mutations/tasks";
import { setTodoComplete } from "@/db/mutations/todos";
import {
  domainEvents,
  eventCursors,
  eventDeliveries,
  jobSchedules,
  notes,
  projects,
  tasks,
  todos,
  user,
} from "@/db/schema";
import { uuidv7 } from "@/lib/ids";
import { ensureBuiltinHandlers } from "@/lib/jobs/builtin";
import { claimJobs } from "@/lib/jobs/claim";
import { enqueue } from "@/lib/jobs/enqueue";
import { findHandler } from "@/lib/jobs/registry";
import { runClaimed } from "@/lib/jobs/runner";
import { connectAccount } from "@/lib/calendar/store";
import type { EventType } from "@/modules/events/catalogue";
import {
  registerConsumer,
  unregisterConsumer,
  type ConsumerContext,
  type EventRecord,
} from "@/modules/events/consumers";
import { currentEventContext, withEventContext } from "@/modules/events/context";
import { deliverDue } from "@/modules/events/deliver";
import { dispatchAll } from "@/modules/events/dispatch";
import { emit, loopGuardHits } from "@/modules/events/emit";
import { MUTATION_EVENTS, type MutationKey } from "@/modules/events/mutation-events";
import { pruneEvents } from "@/modules/events/prune";
import { PermanentError, RetryableError } from "@/modules/events/retry";
import { eventStatus, retryDelivery } from "@/modules/events/status";
import { actAs, createTestUser, ok, type TestUser } from "./harness";

// V3 feature 07 against the real database: every listed mutation writes exactly its events inside its transaction, the log
// cannot be edited, fan-out is once per consumer, retries and dead letters, order per entity, the loop guard, correlation, and
// retention.

const doc = (text: string) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

beforeAll(async () => {
  ensureBuiltinHandlers();
});

afterAll(() => {
  for (const name of ["test.ok", "test.fail", "test.perm", "test.order", "test.skip", "test.chain"])
    unregisterConsumer(name);
});

const maxSeq = async () => {
  const [row] = await db
    .select({ n: sql<number>`coalesce(max(${domainEvents.seq}), 0)::int` })
    .from(domainEvents);
  return row!.n;
};
const eventsSince = (owner: string, seq: number) =>
  db
    .select()
    .from(domainEvents)
    .where(and(eq(domainEvents.ownerId, owner), gt(domainEvents.seq, seq)))
    .orderBy(asc(domainEvents.seq));
const typesSince = async (owner: string, seq: number) =>
  (await eventsSince(owner, seq)).map((e) => e.type).sort();

async function seedTask(userId: string, over: Partial<typeof tasks.$inferInsert> = {}) {
  const [t] = await db
    .insert(tasks)
    .values({ userId, title: "Seeded", sortOrder: 0, ...over })
    .returning();
  return t!;
}
async function seedNote(userId: string) {
  const [n] = await db
    .insert(notes)
    .values({ userId, title: "Seeded note", contentJson: { type: "doc", content: [] } })
    .returning();
  return n!;
}

describe("every listed mutation writes exactly its events", () => {
  type Runner = (who: TestUser, begin: () => Promise<void>) => Promise<void>;
  const defaults = { priority: "NONE" as const };
  const RUNNERS: Record<MutationKey, Runner> = {
    "tasks.createTask": async (p, begin) => {
      await begin();
      await taskMutations.createTask(p.id, { title: "New" }, defaults);
    },
    "tasks.createTasksBatch": async (p, begin) => {
      await begin();
      await taskMutations.createTasksBatch(
        p.id,
        { items: [{ title: "A" }, { title: "B" }] },
        defaults,
      );
    },
    "tasks.updateTask.dueDate": async (p, begin) => {
      const t = await seedTask(p.id);
      await begin();
      await taskMutations.updateTask(p.id, { id: t.id, dueDate: "2026-12-20" });
    },
    "tasks.updateTask.title": async (p, begin) => {
      const t = await seedTask(p.id, { dueDate: "2026-12-20" });
      await begin();
      await taskMutations.updateTask(p.id, { id: t.id, title: "Renamed", dueDate: "2026-12-20" });
    },
    "tasks.completeTask": async (p, begin) => {
      const t = await seedTask(p.id);
      await begin();
      await taskMutations.completeTask(p.id, t.id);
    },
    "tasks.completeTask.recurring": async (p, begin) => {
      const t = await seedTask(p.id, { dueDate: "2026-12-17", recurrenceRule: "FREQ=DAILY" });
      await begin();
      await taskMutations.completeTask(p.id, t.id);
    },
    "tasks.completeTask.alreadyDone": async (p, begin) => {
      const t = await seedTask(p.id, { status: "DONE", completedAt: new Date() });
      await begin();
      await taskMutations.completeTask(p.id, t.id);
    },
    "tasks.undoCompleteTask": async (p, begin) => {
      const t = await seedTask(p.id, { status: "DONE", completedAt: new Date() });
      await begin();
      await taskMutations.undoCompleteTask(p.id, { id: t.id, previousStatus: "PLANNED" });
    },
    "tasks.setTaskStatus": async (p, begin) => {
      const t = await seedTask(p.id);
      await begin();
      await taskMutations.setTaskStatus(p.id, t.id, "IN_PROGRESS");
    },
    "tasks.setTaskStatus.unchanged": async (p, begin) => {
      const t = await seedTask(p.id, { status: "IN_PROGRESS" });
      await begin();
      await taskMutations.setTaskStatus(p.id, t.id, "IN_PROGRESS");
    },
    "tasks.uncompleteTask": async (p, begin) => {
      const t = await seedTask(p.id, { status: "DONE", completedAt: new Date() });
      await begin();
      await taskMutations.uncompleteTask(p.id, t.id);
    },
    "todos.setTodoComplete": async (p, begin) => {
      const [t] = await db
        .insert(todos)
        .values({ userId: p.id, title: "Todo", sortOrder: 0 })
        .returning();
      await begin();
      await setTodoComplete(p.id, t!.id, true);
    },
    "todos.setTodoComplete.untick": async (p, begin) => {
      const [t] = await db
        .insert(todos)
        .values({
          userId: p.id,
          title: "Todo",
          sortOrder: 0,
          isComplete: true,
          completedAt: new Date(),
        })
        .returning();
      await begin();
      await setTodoComplete(p.id, t!.id, false);
    },
    "notes.createNote": async (p, begin) => {
      await begin();
      await createNote(p.id, { title: "N" });
    },
    "notes.saveNoteContent": async (p, begin) => {
      const n = await seedNote(p.id);
      await begin();
      await saveNoteContent(p.id, { id: n.id, contentJson: doc("hi"), baseVersion: n.version });
    },
    "notes.saveNoteTitle": async (p, begin) => {
      const n = await seedNote(p.id);
      await begin();
      await saveNoteTitle(p.id, { id: n.id, title: "New title", baseVersion: n.version });
    },
    "notes.projectNoteFromLive": async (p, begin) => {
      const n = await seedNote(p.id);
      await begin();
      await projectNoteFromLive(p.id, {
        id: n.id,
        contentJson: doc("live"),
        title: "Live",
        emoji: null,
        updatedBy: null,
      });
    },
    "note-tree.createSubNote": async (p, begin) => {
      const n = await seedNote(p.id);
      await begin();
      await createSubNote(p.id, { parentId: n.id, title: "Child" });
    },
    "templates.createNoteFromTemplate": async (p, begin) => {
      actAs(p);
      const t = ok(await templateActions.createTemplate({ name: "Standup" }));
      await begin();
      ok(await templateActions.createNoteFromTemplate({ templateId: t.id }));
    },
    "journal.createJournalEntry": async (p, begin) => {
      await begin();
      await createJournalEntry(p.id, "2026-12-01", {});
    },
    "projects.createProject": async (p, begin) => {
      await begin();
      await createProject(p.id, { name: "Plan" });
    },
    "sharing.acceptInvitation.project": async (p, begin) => {
      const guest = await createTestUser("ev-guest");
      const [project] = await db
        .insert(projects)
        .values({ userId: p.id, name: "Shared" })
        .returning({ id: projects.id });
      actAs(p);
      ok(
        await sharing.inviteToShare({
          type: "PROJECT",
          id: project!.id,
          email: guest.email,
          role: "EDITOR",
        }),
      );
      const token = new URL(hoisted.sent[hoisted.sent.length - 1]!.link).searchParams.get("token")!;
      await begin();
      actAs(guest);
      ok(await sharing.acceptInvitation({ token }));
    },
    "comments.createThread": async (p, begin) => {
      const n = await seedNote(p.id);
      await begin();
      actAs(p);
      ok(await commentActions.createThread({ targetType: "NOTE", targetId: n.id, body: "First" }));
    },
    "comments.replyToThread": async (p, begin) => {
      const n = await seedNote(p.id);
      actAs(p);
      const thread = ok(
        await commentActions.createThread({ targetType: "NOTE", targetId: n.id, body: "First" }),
      );
      await begin();
      ok(await commentActions.replyToThread({ threadId: thread.id, body: "Reply" }));
    },
    "calendar.connectAccount": async (p, begin) => {
      await begin();
      await connectAccount(p.id, {
        accessToken: "access",
        refreshToken: "refresh",
        scopes: ["calendar"],
        account: { id: `acct-${p.id}`, email: "cal@integration.test" },
      });
    },
  };

  it("has a runner for every registry entry and none extra", () => {
    expect(Object.keys(RUNNERS).sort()).toEqual(Object.keys(MUTATION_EVENTS).sort());
  });

  for (const key of Object.keys(MUTATION_EVENTS) as MutationKey[]) {
    it(`${key}`, async () => {
      const person = await createTestUser("ev-reg");
      let from = 0;
      await RUNNERS[key](person, async () => {
        from = await maxSeq();
      });
      const expected = [...MUTATION_EVENTS[key]].sort() as EventType[];
      // The owner's workspace: for the share, the owner is `person` too.
      expect(await typesSince(person.id, from)).toEqual(expected);
    });
  }

  it("a recurring completion's events and the new task all belong to the owner, with no content in them", async () => {
    const person = await createTestUser("ev-recur");
    const t = await seedTask(person.id, {
      title: "Secret board plan",
      dueDate: "2026-12-17",
      recurrenceRule: "FREQ=DAILY",
    });
    const from = await maxSeq();
    await taskMutations.completeTask(person.id, t.id);
    const rows = await eventsSince(person.id, from);
    expect(JSON.stringify(rows.map((r) => r.payload))).not.toContain("Secret");
    const completed = rows.find((r) => r.type === "task.completed")!;
    expect(completed).toMatchObject({ entityType: "task", entityId: t.id });
    expect(completed.payload).toMatchObject({ recurring: true, priority: "NONE" });
    expect(rows.filter((r) => r.type === "task.created")).toHaveLength(1);
  });

  it("the journal entry and the template note carry what they should", async () => {
    const person = await createTestUser("ev-facts");
    actAs(person);
    const from = await maxSeq();
    const made = ok(await templateActions.createTemplate({ name: "T" }));
    const fresh = ok(await templateActions.createNoteFromTemplate({ templateId: made.id }));
    await createJournalEntry(person.id, "2026-12-02", {});
    const rows = await eventsSince(person.id, from);
    expect(rows.find((r) => r.type === "note.created")).toMatchObject({
      entityId: fresh.id,
      payload: { fromTemplateId: made.id },
    });
    expect(rows.find((r) => r.type === "journal.entry_created")?.payload).toEqual({
      journalDate: "2026-12-02",
    });
  });
});

describe("the event comes with the change or not at all", () => {
  it("a change rolled back after emitting leaves no event and no task", async () => {
    const person = await createTestUser("ev-rb1");
    const from = await maxSeq();
    const id = uuidv7();
    await expect(
      db.transaction(async (tx) => {
        await taskMutations.createTask(
          person.id,
          { id, title: "Doomed" },
          { priority: "NONE" },
          tx,
        );
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await eventsSince(person.id, from)).toHaveLength(0);
    expect(await db.select().from(tasks).where(eq(tasks.id, id))).toHaveLength(0);
  });

  it("a failing mutation leaves no event behind", async () => {
    const person = await createTestUser("ev-rb2");
    const from = await maxSeq();
    // A subtask of a task that does not exist fails inside the transaction, after any earlier work.
    await expect(
      taskMutations.createTask(
        person.id,
        { title: "Orphan", parentTaskId: uuidv7() },
        { priority: "NONE" },
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await eventsSince(person.id, from)).toHaveLength(0);
  });

  it("emit refuses an unknown type, an extra key and a mismatched entity, without echoing values", async () => {
    const person = await createTestUser("ev-bad");
    const attempt = (event: unknown) =>
      db.transaction((tx) => emit(tx, event as Parameters<typeof emit>[1]));
    await expect(
      attempt({
        type: "task.deleted",
        entity: { type: "task", id: uuidv7() },
        ownerId: person.id,
        payload: {},
      }),
    ).rejects.toThrow("Unknown event type");
    const bad = attempt({
      type: "task.reopened",
      entity: { type: "task", id: uuidv7() },
      ownerId: person.id,
      payload: { title: "Secret plan" },
    });
    await expect(bad).rejects.toThrow(/Invalid payload for task.reopened/);
    await expect(bad).rejects.not.toThrow(/Secret/);
    await expect(
      attempt({
        type: "task.reopened",
        entity: { type: "note", id: uuidv7() },
        ownerId: person.id,
        payload: {},
      }),
    ).rejects.toThrow(/belongs to a task/);
  });
});

describe("the log is append-only", () => {
  async function one(owner: string, actor: string | null = null) {
    const [row] = await db
      .insert(domainEvents)
      .values({
        type: "task.reopened",
        schemaVersion: 1,
        ownerId: owner,
        actorId: actor,
        source: "SYSTEM",
        entityType: "task",
        entityId: uuidv7(),
        payload: {},
        correlationId: uuidv7(),
      })
      .returning();
    return row!;
  }

  it("refuses an update and a delete from application code", async () => {
    const person = await createTestUser("ev-ao");
    const row = await one(person.id);
    await expect(
      db.update(domainEvents).set({ type: "task.created" }).where(eq(domainEvents.id, row.id)),
    ).rejects.toThrow();
    await expect(
      db
        .update(domainEvents)
        .set({ payload: { a: 1 } })
        .where(eq(domainEvents.id, row.id)),
    ).rejects.toThrow();
    await expect(db.delete(domainEvents).where(eq(domainEvents.id, row.id))).rejects.toThrow();
    expect(await db.select().from(domainEvents).where(eq(domainEvents.id, row.id))).toHaveLength(1);
  });

  it("an account's own events go with it, and their actor is cleared on other people's", async () => {
    const owner = await createTestUser("ev-del-owner");
    const actor = await createTestUser("ev-del-actor");
    const mine = await one(owner.id, actor.id);
    const theirs = await one(actor.id);
    await db.delete(user).where(eq(user.id, actor.id));
    const [kept] = await db.select().from(domainEvents).where(eq(domainEvents.id, mine.id));
    expect(kept?.actorId).toBeNull();
    expect(await db.select().from(domainEvents).where(eq(domainEvents.id, theirs.id))).toHaveLength(
      0,
    );
  });
});

describe("coalescing note.updated", () => {
  it("writes one event for saves in the same five minutes, and another after a quiet spell", async () => {
    const person = await createTestUser("ev-coal");
    const n = await seedNote(person.id);
    const from = await maxSeq();
    const first = await saveNoteContent(person.id, {
      id: n.id,
      contentJson: doc("a"),
      baseVersion: n.version,
    });
    if (first.outcome !== "saved") throw new Error("expected saved");
    const second = await saveNoteContent(person.id, {
      id: n.id,
      contentJson: doc("ab"),
      baseVersion: first.version,
    });
    if (second.outcome !== "saved") throw new Error("expected saved");
    await saveNoteTitle(person.id, { id: n.id, title: "T", baseVersion: second.version });
    expect(await typesSince(person.id, from)).toEqual(["note.updated"]);

    // Another note whose last update event is six minutes old: the next save writes a new one.
    const old = await seedNote(person.id);
    await db.insert(domainEvents).values({
      type: "note.updated",
      schemaVersion: 1,
      ownerId: person.id,
      source: "SYSTEM",
      entityType: "note",
      entityId: old.id,
      payload: {},
      correlationId: uuidv7(),
      occurredAt: new Date(Date.now() - 6 * 60_000),
    });
    const mark = await maxSeq();
    await saveNoteContent(person.id, {
      id: old.id,
      contentJson: doc("z"),
      baseVersion: old.version,
    });
    expect(await typesSince(person.id, mark)).toEqual(["note.updated"]);
  });
});

describe("correlation, actor, source and the loop guard", () => {
  it("an action's events carry the actor, source USER and one correlation id", async () => {
    const person = await createTestUser("ev-corr");
    const from = await maxSeq();
    actAs(person);
    const made = ok(await taskActions.createTask({ title: "Made in the UI" }));
    await taskMutations.updateTask(person.id, { id: made.id, dueDate: "2026-12-30" }); // outside any action
    const rows = await eventsSince(person.id, from);
    const created = rows.find((r) => r.type === "task.created")!;
    expect(created).toMatchObject({
      actorId: person.id,
      source: "USER",
      depth: 0,
      causationId: null,
    });
    expect(created.correlationId).toMatch(/^[0-9a-f-]{36}$/);
    // With no request or job around it, a mutation is the system's.
    expect(rows.find((r) => r.type === "task.due_changed")).toMatchObject({
      actorId: null,
      source: "SYSTEM",
    });
  });

  it("a job's events carry its correlation id, as the system", async () => {
    const person = await createTestUser("ev-job");
    const t = await seedTask(person.id);
    const correlationId = uuidv7();
    const { registerHandler } = await import("@/lib/jobs/registry");
    if (!findHandler("test.events_complete")) {
      const { z } = await import("zod");
      registerHandler({
        type: "test.events_complete",
        queue: "default",
        schema: z.object({ id: z.string() }).strict(),
        run: async (_ctx, payload) => {
          await taskMutations.completeTask(person.id, payload.id);
        },
      });
    }
    await enqueue(db, {
      type: "test.events_complete",
      payload: { id: t.id },
      userId: person.id,
      correlationId,
    });
    const from = await maxSeq();
    const claimed = (await claimJobs("ev-worker", ["default"], 50)).filter(
      (j) => j.type === "test.events_complete",
    );
    for (const job of claimed) await runClaimed("ev-worker", job);
    const completed = (await eventsSince(person.id, from)).find(
      (r) => r.type === "task.completed",
    )!;
    expect(completed).toMatchObject({ source: "SYSTEM", actorId: null, correlationId });
  });

  it("refuses an event past depth 3, counts it, and writes nothing", async () => {
    const person = await createTestUser("ev-loop");
    const hits = loopGuardHits();
    const fire = (depth: number) =>
      withEventContext({ depth, source: "AUTOMATION:1", correlationId: uuidv7() }, () =>
        db.transaction((tx) =>
          emit(tx, {
            type: "task.reopened",
            entity: { type: "task", id: uuidv7() },
            ownerId: person.id,
            payload: {},
          }),
        ),
      );
    expect(await fire(3)).toMatchObject({ emitted: true });
    expect(await fire(4)).toEqual({ emitted: false, reason: "DEPTH" });
    expect(loopGuardHits()).toBe(hits + 1);
    const rows = await db.select().from(domainEvents).where(eq(domainEvents.ownerId, person.id));
    expect(rows.map((r) => r.depth)).toEqual([3]);
    expect(rows[0]).toMatchObject({ source: "AUTOMATION:1" });
  });
});

// ---- dispatch and delivery ----------------------------------------------------------------------------------------

type Handler = (event: EventRecord, ctx: ConsumerContext) => Promise<void>;
function consumer(name: string, types: EventType[], handle: Handler, maxAttempts?: number) {
  unregisterConsumer(name);
  registerConsumer({ name, types, handle, maxAttempts });
}
const deliveriesOf = (consumerName: string, eventIds: string[]) =>
  db
    .select()
    .from(eventDeliveries)
    .where(
      and(eq(eventDeliveries.consumer, consumerName), inArray(eventDeliveries.eventId, eventIds)),
    );
const makeDue = (consumerName: string) =>
  db
    .update(eventDeliveries)
    .set({ nextAttemptAt: new Date(Date.now() - 1000) })
    .where(
      and(
        eq(eventDeliveries.consumer, consumerName),
        inArray(eventDeliveries.status, ["FAILED", "PENDING", "RUNNING"]),
      ),
    );
const far = () => Date.now() + 15_000;

async function emitTo(
  ownerId: string,
  type: "task.reopened" | "task.created" = "task.reopened",
  entityId = uuidv7(),
) {
  return db.transaction(async (tx) => {
    const payload = type === "task.created" ? { priority: "NONE" as const, hasParent: false } : {};
    const result = await emit(tx, {
      type,
      entity: { type: "task", id: entityId },
      ownerId,
      payload,
    } as Parameters<typeof emit>[1]);
    if (!result.emitted) throw new Error("not emitted");
    return result.id;
  });
}

describe("fan-out", () => {
  it("makes one delivery per consumer per event, even with two dispatchers racing", async () => {
    const person = await createTestUser("ev-fan");
    const seen: string[] = [];
    consumer("test.ok", ["task.reopened"], async (e) => {
      if (e.ownerId === person.id) seen.push(e.id);
    });
    consumer("test.skip", ["task.created"], async () => {});
    const ids = [await emitTo(person.id), await emitTo(person.id), await emitTo(person.id)];
    await Promise.all([dispatchAll(), dispatchAll()]);
    const rows = await deliveriesOf("test.ok", ids);
    expect(rows).toHaveLength(3);
    // Another consumer subscribed to a different type gets nothing for these.
    expect(await deliveriesOf("test.skip", ids)).toHaveLength(0);
    await deliverDue(far());
    expect((await deliveriesOf("test.ok", ids)).every((r) => r.status === "DONE")).toBe(true);
    expect(seen.sort()).toEqual([...ids].sort());
    // Running the dispatcher again changes nothing.
    await dispatchAll();
    expect(await deliveriesOf("test.ok", ids)).toHaveLength(3);
  });

  it("does not skip an event whose transaction commits after a later one", async () => {
    const person = await createTestUser("ev-late");
    consumer("test.ok", ["task.reopened"], async () => {});
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let lateId = "";
    const slow = db.transaction(async (tx) => {
      const r = await emit(tx, {
        type: "task.reopened",
        entity: { type: "task", id: uuidv7() },
        ownerId: person.id,
        payload: {},
      });
      if (r.emitted) lateId = r.id;
      await gate; // still open while the next event commits
    });
    await new Promise((r) => setTimeout(r, 100));
    const early = await emitTo(person.id); // higher seq, commits first
    await dispatchAll();
    // The open transaction holds the dispatcher back: nothing past it is handed out yet.
    expect(await deliveriesOf("test.ok", [early])).toHaveLength(0);
    release();
    await slow;
    await dispatchAll();
    expect(await deliveriesOf("test.ok", [early, lateId])).toHaveLength(2);
  });
});

describe("delivery, retries and dead letters", () => {
  it("retries on the schedule, then dead-letters; another consumer is unaffected", async () => {
    const person = await createTestUser("ev-retry");
    let okCalls = 0;
    let failCalls = 0;
    consumer("test.ok", ["task.reopened"], async (e) => {
      if (e.ownerId === person.id) okCalls += 1;
    });
    consumer(
      "test.fail",
      ["task.reopened"],
      async (e) => {
        if (e.ownerId !== person.id) return;
        failCalls += 1;
        throw new RetryableError("PROVIDER_DOWN");
      },
      3,
    );
    const id = await emitTo(person.id);
    await dispatchAll();
    await deliverDue(far());
    const [first] = await deliveriesOf("test.fail", [id]);
    expect(first).toMatchObject({ status: "FAILED", attempts: 1, lastErrorCode: "PROVIDER_DOWN" });
    const wait = first!.nextAttemptAt.getTime() - Date.now();
    expect(wait).toBeGreaterThan(50_000);
    expect(wait).toBeLessThanOrEqual(60_000);
    expect((await deliveriesOf("test.ok", [id]))[0]).toMatchObject({ status: "DONE" });

    // Not due yet: nothing runs.
    await deliverDue(far());
    expect(failCalls).toBe(1);

    await makeDue("test.fail");
    await deliverDue(far());
    const [second] = await deliveriesOf("test.fail", [id]);
    expect(second).toMatchObject({ status: "FAILED", attempts: 2 });
    expect(second!.nextAttemptAt.getTime() - Date.now()).toBeGreaterThan(4 * 60_000);

    await makeDue("test.fail");
    await deliverDue(far());
    expect((await deliveriesOf("test.fail", [id]))[0]).toMatchObject({
      status: "DEAD",
      attempts: 3,
      lastErrorCode: "PROVIDER_DOWN",
    });
    expect(failCalls).toBe(3);
    expect(okCalls).toBe(1);

    // An operator fixes the cause and puts it back: it runs again from the start, writing no new event.
    const before = await maxSeq();
    expect(await retryDelivery(id, "test.fail")).toBe(true);
    expect(await retryDelivery(id, "test.ok")).toBe(false);
    expect((await deliveriesOf("test.fail", [id]))[0]).toMatchObject({
      status: "PENDING",
      attempts: 0,
    });
    expect(await maxSeq()).toBe(before);
  });

  it("a permanent error goes straight to dead, and stores only a code", async () => {
    const person = await createTestUser("ev-perm");
    consumer("test.perm", ["task.reopened"], async (e) => {
      if (e.ownerId === person.id) throw new PermanentError("BAD_SHAPE");
    });
    const id = await emitTo(person.id);
    await dispatchAll();
    await deliverDue(far());
    expect((await deliveriesOf("test.perm", [id]))[0]).toMatchObject({
      status: "DEAD",
      attempts: 1,
      lastErrorCode: "BAD_SHAPE",
    });
  });

  it("an unexpected error is stored as UNEXPECTED, never with its text", async () => {
    const person = await createTestUser("ev-unexp");
    consumer("test.fail", ["task.reopened"], async (e) => {
      if (e.ownerId === person.id)
        throw new Error("Could not email ada@example.com about 'Secret plan'");
    });
    const id = await emitTo(person.id);
    await dispatchAll();
    await deliverDue(far());
    const [row] = await deliveriesOf("test.fail", [id]);
    expect(row).toMatchObject({ status: "FAILED", lastErrorCode: "UNEXPECTED" });
    expect(JSON.stringify(row)).not.toContain("Secret");
    unregisterConsumer("test.fail");
  });

  it("delivering the same event twice has one effect when the consumer uses the key", async () => {
    const person = await createTestUser("ev-idem");
    const effects = new Set<string>();
    let calls = 0;
    consumer("test.ok", ["task.reopened"], async (e, ctx) => {
      if (e.ownerId !== person.id) return;
      calls += 1;
      effects.add(ctx.idempotencyKey);
    });
    const id = await emitTo(person.id);
    await dispatchAll();
    await deliverDue(far());
    // A crash after the effect but before the answer: the delivery runs again.
    await db
      .update(eventDeliveries)
      .set({
        status: "PENDING",
        attempts: 0,
        doneAt: null,
        nextAttemptAt: new Date(Date.now() - 1000),
      })
      .where(and(eq(eventDeliveries.eventId, id), eq(eventDeliveries.consumer, "test.ok")));
    await deliverDue(far());
    expect(calls).toBe(2);
    expect([...effects]).toEqual([`${id}:test.ok`]);
  });

  it("a worker that vanished mid-delivery has its claim taken over once the lease runs out", async () => {
    const person = await createTestUser("ev-lease");
    consumer("test.ok", ["task.reopened"], async () => {});
    const id = await emitTo(person.id);
    await dispatchAll();
    await db
      .update(eventDeliveries)
      .set({ status: "RUNNING", attempts: 1, nextAttemptAt: new Date(Date.now() + 120_000) })
      .where(and(eq(eventDeliveries.eventId, id), eq(eventDeliveries.consumer, "test.ok")));
    await deliverDue(far());
    expect((await deliveriesOf("test.ok", [id]))[0]).toMatchObject({ status: "RUNNING" }); // still leased
    await makeDue("test.ok");
    await deliverDue(far());
    expect((await deliveriesOf("test.ok", [id]))[0]).toMatchObject({ status: "DONE", attempts: 2 });
  });
});

describe("order within an entity", () => {
  it("gives a consumer event N+1 of an entity only after N is dealt with, while other entities carry on", async () => {
    const person = await createTestUser("ev-order");
    const log: string[] = [];
    let failFirst = true;
    consumer("test.order", ["task.reopened", "task.created"], async (e) => {
      if (e.ownerId !== person.id) return;
      log.push(`${e.entityId.slice(-4)}:${e.type}`);
      if (e.type === "task.reopened" && failFirst) {
        failFirst = false;
        throw new RetryableError("TRY_LATER");
      }
    });
    const same = uuidv7();
    const other = uuidv7();
    const n = await emitTo(person.id, "task.reopened", same);
    const n1 = await emitTo(person.id, "task.created", same);
    const o = await emitTo(person.id, "task.created", other);
    await dispatchAll();
    await deliverDue(far());
    // N failed and waits: N+1 of the same entity is held back; the other entity was delivered.
    expect((await deliveriesOf("test.order", [n]))[0]).toMatchObject({ status: "FAILED" });
    expect((await deliveriesOf("test.order", [n1]))[0]).toMatchObject({
      status: "PENDING",
      attempts: 0,
    });
    expect((await deliveriesOf("test.order", [o]))[0]).toMatchObject({ status: "DONE" });
    expect(log).toEqual([`${same.slice(-4)}:task.reopened`, `${other.slice(-4)}:task.created`]);

    await makeDue("test.order");
    await deliverDue(far());
    await deliverDue(far());
    expect((await deliveriesOf("test.order", [n, n1])).map((r) => r.status)).toEqual([
      "DONE",
      "DONE",
    ]);
    expect(log.slice(-2)).toEqual([
      `${same.slice(-4)}:task.reopened`,
      `${same.slice(-4)}:task.created`,
    ]);
  });
});

describe("access is checked when the consumer runs", () => {
  it("skips a delivery for a person who cannot see the entity, with a code", async () => {
    const person = await createTestUser("ev-acc");
    const stranger = await createTestUser("ev-acc-stranger");
    const t = await seedTask(person.id);
    const results: Record<string, string> = {};
    consumer("test.skip", ["task.reopened"], async (e, ctx) => {
      if (e.ownerId !== person.id) return;
      await ctx.requireAccess(person.id);
      results.owner = "ok";
      await ctx.requireAccess(stranger.id);
      results.stranger = "ok";
    });
    const id = await emitTo(person.id, "task.reopened", t.id);
    await dispatchAll();
    await deliverDue(far());
    expect(results).toEqual({ owner: "ok" });
    expect((await deliveriesOf("test.skip", [id]))[0]).toMatchObject({
      status: "SKIPPED",
      lastErrorCode: "ACCESS_REVOKED",
    });
  });
});

describe("what a consumer writes is traced back to the event", () => {
  it("carries the correlation id, the causing event, one more depth and the consumer as source", async () => {
    const person = await createTestUser("ev-chain");
    let childId: string | undefined;
    consumer("test.chain", ["task.created"], async (e) => {
      if (e.ownerId !== person.id) return;
      const r = await db.transaction((tx) =>
        emit(tx, {
          type: "task.reopened",
          entity: { type: "task", id: e.entityId },
          ownerId: e.ownerId,
          payload: {},
        }),
      );
      if (r.emitted) childId = r.id;
    });
    const parent = await emitTo(person.id, "task.created");
    await dispatchAll();
    await deliverDue(far());
    const [parentRow] = await db.select().from(domainEvents).where(eq(domainEvents.id, parent));
    const [child] = await db.select().from(domainEvents).where(eq(domainEvents.id, childId!));
    expect(child).toMatchObject({
      causationId: parent,
      depth: parentRow!.depth + 1,
      source: "CONSUMER:test.chain",
      correlationId: parentRow!.correlationId,
    });
    expect(currentEventContext()).toBeUndefined();
  });
});

describe("the jobs", () => {
  it("are registered and scheduled", async () => {
    expect(findHandler("events.process")).toBeDefined();
    expect(findHandler("events.prune")).toBeDefined();
    const schedules = await db
      .select()
      .from(jobSchedules)
      .where(inArray(jobSchedules.name, ["events.process", "events.prune"]));
    expect(schedules.map((s) => [s.name, s.cron]).sort()).toEqual([
      ["events.process", "every 15s"],
      ["events.prune", "daily 03:30 UTC"],
    ]);
    const [cursor] = await db.select().from(eventCursors);
    expect(cursor?.name).toBe("dispatch");
  });

  it("events.process fans out and delivers", async () => {
    const person = await createTestUser("ev-proc");
    let got = 0;
    consumer("test.ok", ["task.reopened"], async (e) => {
      if (e.ownerId === person.id) got += 1;
    });
    await emitTo(person.id);
    await findHandler("events.process")!.run({ log: () => {} } as never, {} as never);
    expect(got).toBe(1);
  });
});

describe("retention and status", () => {
  it("removes only old events and finished deliveries, and keeps the rest", async () => {
    const person = await createTestUser("ev-prune");
    const old = (days: number) => new Date(Date.now() - days * 86_400_000);
    const row = async (days: number) => {
      const [e] = await db
        .insert(domainEvents)
        .values({
          type: "task.reopened",
          schemaVersion: 1,
          ownerId: person.id,
          source: "SYSTEM",
          entityType: "task",
          entityId: uuidv7(),
          payload: {},
          correlationId: uuidv7(),
          occurredAt: old(days),
        })
        .returning({ id: domainEvents.id });
      return e!.id;
    };
    const ancient = await row(120);
    const recent = await row(5);
    const delivery = (eventId: string, status: string, days: number) =>
      db.insert(eventDeliveries).values({
        eventId,
        consumer: `test.prune_${status.toLowerCase()}_${days}`,
        status,
        doneAt: old(days),
      });
    await delivery(recent, "DONE", 40); // finished long ago: goes
    await delivery(recent, "DONE", 3); // finished lately: stays
    await delivery(recent, "SKIPPED", 31); // goes
    await delivery(recent, "DEAD", 31); // dead for a month: goes
    await delivery(recent, "DEAD", 2); // dead recently: stays for inspection
    await delivery(ancient, "DONE", 100); // goes with its event

    const removed = await pruneEvents(90);
    expect(removed.events).toBeGreaterThanOrEqual(1);
    expect(await db.select().from(domainEvents).where(eq(domainEvents.id, ancient))).toHaveLength(
      0,
    );
    expect(await db.select().from(domainEvents).where(eq(domainEvents.id, recent))).toHaveLength(1);
    const left = await db.select().from(eventDeliveries).where(eq(eventDeliveries.eventId, recent));
    expect(left.map((d) => d.consumer).sort()).toEqual(["test.prune_dead_2", "test.prune_done_3"]);
    expect(
      await db.select().from(eventDeliveries).where(eq(eventDeliveries.eventId, ancient)),
    ).toHaveLength(0);
  });

  it("reports counts by status and the dispatch backlog", async () => {
    const person = await createTestUser("ev-status");
    consumer("test.ok", ["task.reopened"], async () => {});
    await dispatchAll();
    await emitTo(person.id);
    const before = await eventStatus();
    expect(before.undispatched).toBeGreaterThanOrEqual(0);
    await dispatchAll();
    const status = await eventStatus();
    expect(status.undispatched).toBe(0);
    const ok1 = status.consumers.find((c) => c.consumer === "test.ok")!;
    expect(ok1.pending).toBeGreaterThanOrEqual(1);
    expect(ok1.oldestWaitingSeconds).toBeGreaterThanOrEqual(0);
    await deliverDue(far());
  });
});

// A bare client is not a transaction: the compiler refuses it (checked by `pnpm typecheck`).
describe("types", () => {
  it("emit needs a transaction handle", () => {
    // @ts-expect-error the bare client has no rollback and is not a transaction
    const bare: Parameters<typeof emit>[0] = db;
    expect(bare).toBe(db);
  });
});
