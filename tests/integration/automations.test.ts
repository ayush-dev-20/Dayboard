import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db/client";
import { createProject } from "@/db/mutations/projects";
import { createTag } from "@/db/mutations/tags";
import { createTemplate } from "@/db/mutations/templates";
import * as taskMutations from "@/db/mutations/tasks";
import {
  approvalRequests,
  auditLog,
  automationEffects,
  automationRunSteps,
  automationRuns,
  automations,
  domainEvents,
  eventDeliveries,
  notes,
  notifications,
  taskTags,
  tasks,
} from "@/db/schema";
import { ensureBuiltinHandlers } from "@/lib/jobs/builtin";
import { claimJobs } from "@/lib/jobs/claim";
import { runClaimed } from "@/lib/jobs/runner";
import { deliverDue } from "@/modules/events/deliver";
import { dispatchAll } from "@/modules/events/dispatch";
import { listAutomationPicks } from "@/modules/automations/queries";
import { expireApprovals, scanSchedules } from "@/modules/automations/scan";
import {
  createAutomation,
  decideApproval,
  previewAutomation,
  retryRun,
  runAutomationNow,
  setAutomationEnabled,
  updateAutomation,
} from "@/modules/automations/service";
import { projects } from "@/db/schema";
import { createTestUser, type TestUser } from "./harness";

// V3 feature 08 against the real database: an event makes one run, a run does each thing once, conditions read fresh data,
// loops stop, and what the owner did not allow never happens.

beforeAll(() => ensureBuiltinHandlers());
afterAll(() => undefined);

const defaults = { priority: "NONE" as const };
const doc = (text: string) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

/** Moves events to consumers and runs every job that is due, a few times over (a run can cause more events). */
async function pump(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await dispatchAll();
    await deliverDue(Date.now() + 10_000);
    const claimed = await claimJobs("auto-worker", ["default"], 50);
    for (const job of claimed) await runClaimed("auto-worker", job);
  }
}

async function makeAutomation(
  who: TestUser,
  definition: unknown,
  options: { name?: string; enable?: boolean } = {},
) {
  const { id } = await createAutomation(who.id, { name: options.name ?? "Test", definition });
  if (options.enable !== false) {
    await previewAutomation(who.id, { id });
    await setAutomationEnabled(who.id, { id, enabled: true });
  }
  return id;
}

const runsOf = (automationId: string) =>
  db
    .select()
    .from(automationRuns)
    .where(eq(automationRuns.automationId, automationId))
    .orderBy(asc(automationRuns.createdAt));

async function seedTask(userId: string, over: Partial<typeof tasks.$inferInsert> = {}) {
  const [t] = await db
    .insert(tasks)
    .values({ userId, title: "Seeded", sortOrder: 0, ...over })
    .returning();
  return t!;
}

const whenCompleted = (conditions: unknown[], actions: unknown[]) => ({
  trigger: { type: "task.completed", config: {} },
  conditions,
  actions,
});

describe("an event makes one run, and each effect happens once", () => {
  it("creates a note from a template when a task in the project is completed", async () => {
    const who = await createTestUser("auto-core");
    const project = await createProject(who.id, { name: "OZZI" });
    const template = await createTemplate(who.id, {
      name: "Review",
      titlePattern: "Review {{date}}",
      contentJson: doc("What went well for {{title}}?"),
    });
    const id = await makeAutomation(
      who,
      whenCompleted(
        [{ type: "project", config: { mode: "IS", projectId: project.id } }],
        [
          {
            type: "create_note",
            config: {
              templateId: template.id,
              title: "Review: {{task.title}}",
              useSubjectProject: true,
              linkToSubject: true,
            },
          },
        ],
      ),
    );
    const task = await seedTask(who.id, { title: "Ship it", projectId: project.id });
    await taskMutations.completeTask(who.id, task.id);
    await pump();

    const [run] = await runsOf(id);
    expect(run).toMatchObject({ status: "SUCCEEDED", userId: who.id, automationVersion: 1 });
    expect(run!.summary).toBe("Ran 1 action: created a note.");
    const created = await db.select().from(notes).where(eq(notes.userId, who.id));
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ title: "Review: Ship it", projectId: project.id });
    // Feature 03's placeholders in the template's own text are filled once, with the new note's title.
    expect(created[0]!.contentText).toContain("What went well for Review: Ship it?");

    // The created note's event names the automation, the cause and one more hop.
    const [noteEvent] = await db
      .select()
      .from(domainEvents)
      .where(and(eq(domainEvents.type, "note.created"), eq(domainEvents.entityId, created[0]!.id)));
    expect(noteEvent).toMatchObject({
      source: `AUTOMATION:${id}`,
      actorId: null,
      depth: 1,
      correlationId: run!.correlationId,
    });
    expect(noteEvent!.causationId).toBe(run!.eventId);
    // An announcement of the run, and one audit row with ids and counts only.
    const [triggered] = await db
      .select()
      .from(domainEvents)
      .where(and(eq(domainEvents.type, "automation.triggered"), eq(domainEvents.entityId, id)));
    expect(triggered!.payload).toEqual({ automationId: id, runId: run!.id });
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.userId, who.id));
    expect(audit).toMatchObject({ source: "AUTOMATION", proposalId: `automation:${run!.id}` });
    expect(JSON.stringify(audit)).not.toContain("Ship it");
  });

  it("the same event delivered twice makes one run and one note", async () => {
    const who = await createTestUser("auto-twice");
    const id = await makeAutomation(
      who,
      whenCompleted([], [{ type: "create_note", config: { title: "Done: {{task.title}}" } }]),
    );
    const task = await seedTask(who.id);
    await taskMutations.completeTask(who.id, task.id);
    await pump();
    // Deliver the event again: put its delivery back to pending.
    await db
      .update(eventDeliveries)
      .set({ status: "PENDING", nextAttemptAt: new Date(Date.now() - 1000) })
      .where(
        and(
          eq(eventDeliveries.consumer, "automation.match"),
          sql`${eventDeliveries.eventId} in (select id from domain_events where owner_id = ${who.id})`,
        ),
      );
    await pump();
    expect(await runsOf(id)).toHaveLength(1);
    expect(await db.select().from(notes).where(eq(notes.userId, who.id))).toHaveLength(1);
  });

  it("a step already done is not done again when the run is picked up a second time", async () => {
    const who = await createTestUser("auto-resume");
    const id = await makeAutomation(
      who,
      whenCompleted(
        [],
        [
          { type: "create_note", config: { title: "Once" } },
          { type: "notify", config: {} },
        ],
      ),
    );
    const task = await seedTask(who.id);
    await taskMutations.completeTask(who.id, task.id);
    await pump();
    const [run] = await runsOf(id);
    expect(run!.status).toBe("SUCCEEDED");
    // Crash after the effect but before the step was marked done: the step row is back to pending, the effect row stays.
    await db
      .update(automationRunSteps)
      .set({ status: "PENDING", result: null })
      .where(eq(automationRunSteps.runId, run!.id));
    await db
      .update(automationRuns)
      .set({ status: "QUEUED", endedAt: null })
      .where(eq(automationRuns.id, run!.id));
    const { runAutomationRun } = await import("@/modules/automations/runner");
    await runAutomationRun(run!.id, { attempt: 2, maxAttempts: 4 });
    expect(await db.select().from(notes).where(eq(notes.userId, who.id))).toHaveLength(1);
    expect(
      await db.select().from(notifications).where(eq(notifications.userId, who.id)),
    ).toHaveLength(1);
    expect(
      await db.select().from(automationEffects).where(eq(automationEffects.runId, run!.id)),
    ).toHaveLength(2);
  });
});

describe("conditions read fresh data", () => {
  it("skips a run whose conditions are not met, and says which", async () => {
    const who = await createTestUser("auto-skip");
    const project = await createProject(who.id, { name: "Other" });
    const id = await makeAutomation(
      who,
      whenCompleted(
        [{ type: "project", config: { mode: "IS", projectId: project.id } }],
        [{ type: "notify", config: {} }],
      ),
    );
    const task = await seedTask(who.id); // no project
    await taskMutations.completeTask(who.id, task.id);
    await pump();
    const [run] = await runsOf(id);
    expect(run).toMatchObject({ status: "SKIPPED", skipReason: "CONDITIONS_NOT_MET" });
    expect(
      await db.select().from(notifications).where(eq(notifications.userId, who.id)),
    ).toHaveLength(0);
  });

  it("matches each kind of condition and fails it correctly", async () => {
    const who = await createTestUser("auto-conds");
    const tag = await createTag(who.id, { name: "urgent" });
    const today = new Date().toISOString().slice(0, 10);
    const cases: {
      cond: unknown;
      yes: Partial<typeof tasks.$inferInsert>;
      no: Partial<typeof tasks.$inferInsert>;
    }[] = [
      {
        cond: { type: "priority", config: { priority: "HIGH" } },
        yes: { priority: "HIGH" },
        no: { priority: "LOW" },
      },
      {
        cond: { type: "title_contains", config: { text: "RELEASE" } },
        yes: { title: "Plan the release" },
        no: { title: "Lunch" },
      },
      {
        cond: { type: "due_within", config: { days: 3 } },
        yes: { dueDate: today },
        no: { dueDate: "2000-01-01" },
      },
    ];
    for (const c of cases) {
      const id = await makeAutomation(
        who,
        whenCompleted([c.cond], [{ type: "notify", config: {} }]),
        { name: "C" },
      );
      const yes = await seedTask(who.id, c.yes);
      const no = await seedTask(who.id, c.no);
      await taskMutations.completeTask(who.id, yes.id);
      await taskMutations.completeTask(who.id, no.id);
      await pump();
      const runs = await runsOf(id);
      expect(runs.map((r) => r.status).sort()).toEqual(["SKIPPED", "SUCCEEDED"]);
      await setAutomationEnabled(who.id, { id, enabled: false });
    }
    // A tag.
    const id = await makeAutomation(
      who,
      whenCompleted([{ type: "tag", config: { tagId: tag.id } }], [{ type: "notify", config: {} }]),
    );
    const tagged = await seedTask(who.id);
    await db.insert(taskTags).values({ taskId: tagged.id, tagId: tag.id, userId: who.id });
    const plain = await seedTask(who.id);
    await taskMutations.completeTask(who.id, tagged.id);
    await taskMutations.completeTask(who.id, plain.id);
    await pump();
    expect((await runsOf(id)).map((r) => r.status).sort()).toEqual(["SKIPPED", "SUCCEEDED"]);
  });

  it("skips a run whose item was deleted before it ran", async () => {
    const who = await createTestUser("auto-gone");
    const id = await makeAutomation(who, whenCompleted([], [{ type: "notify", config: {} }]));
    const task = await seedTask(who.id);
    await taskMutations.completeTask(who.id, task.id);
    await dispatchAll();
    await deliverDue(Date.now() + 10_000); // the run is queued
    await db.delete(tasks).where(eq(tasks.id, task.id));
    await pump();
    const [run] = await runsOf(id);
    expect(run).toMatchObject({ status: "SKIPPED", skipReason: "ITEM_GONE" });
  });
});

describe("loops stop", () => {
  it("an automation does not react to what it made itself", async () => {
    const who = await createTestUser("auto-self");
    const id = await makeAutomation(who, {
      trigger: { type: "task.created", config: {} },
      conditions: [],
      actions: [{ type: "create_task", config: { title: "Follow-up" } }],
    });
    await seedTask(who.id, { title: "Original" });
    await taskMutations.createTask(who.id, { title: "Start" }, defaults);
    await pump(8);
    const made = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.userId, who.id), eq(tasks.title, "Follow-up")));
    expect(made).toHaveLength(1);
    expect((await runsOf(id)).length).toBe(1);
  });

  it("a chain of automations stops at depth 3", async () => {
    const who = await createTestUser("auto-chain");
    const link = (from: string, to: string) =>
      makeAutomation(
        who,
        {
          trigger: { type: "task.created", config: {} },
          conditions: [{ type: "title_contains", config: { text: from } }],
          actions: [{ type: "create_task", config: { title: to } }],
        },
        { name: `${from}->${to}` },
      );
    await link("start", "alpha");
    await link("alpha", "beta");
    await link("beta", "gamma");
    const last = await link("gamma", "delta");
    await taskMutations.createTask(who.id, { title: "start" }, defaults);
    await pump(12);
    const titles = (await db.select({ t: tasks.title }).from(tasks).where(eq(tasks.userId, who.id)))
      .map((r) => r.t)
      .sort();
    expect(titles).toEqual(["alpha", "beta", "gamma", "start"]);
    const lastRuns = await runsOf(last);
    expect(lastRuns.map((r) => r.skipReason)).toContain("DEPTH_LIMIT");
    expect(lastRuns.every((r) => r.status === "SKIPPED")).toBe(true);
  });
});

describe("editing", () => {
  it("editing an enabled automation turns it off until it is previewed again", async () => {
    const who = await createTestUser("auto-edit");
    const id = await makeAutomation(who, whenCompleted([], [{ type: "notify", config: {} }]));
    const out = await updateAutomation(who.id, {
      id,
      definition: whenCompleted(
        [{ type: "title_contains", config: { text: "x" } }],
        [{ type: "notify", config: {} }],
      ),
    });
    expect(out).toEqual({ version: 2, enabled: false });
    await expect(setAutomationEnabled(who.id, { id, enabled: true })).rejects.toThrow(/preview/i);
    await previewAutomation(who.id, { id });
    await setAutomationEnabled(who.id, { id, enabled: true });
    const [row] = await db.select().from(automations).where(eq(automations.id, id));
    expect(row).toMatchObject({ enabled: true, version: 2, previewedVersion: 2 });
  });

  it("renaming changes nothing else", async () => {
    const who = await createTestUser("auto-rename");
    const id = await makeAutomation(who, whenCompleted([], [{ type: "notify", config: {} }]));
    const out = await updateAutomation(who.id, { id, name: "New name" });
    expect(out).toEqual({ version: 1, enabled: true });
  });
});

describe("authorization", () => {
  it("refuses another person's project, tag or template when saving", async () => {
    const mine = await createTestUser("auto-auth-a");
    const other = await createTestUser("auto-auth-b");
    const theirs = await createProject(other.id, { name: "Theirs" });
    await expect(
      createAutomation(mine.id, {
        name: "Bad",
        definition: whenCompleted(
          [{ type: "project", config: { mode: "IS", projectId: theirs.id } }],
          [{ type: "notify", config: {} }],
        ),
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(
      createAutomation(mine.id, {
        name: "Bad",
        definition: whenCompleted([], [{ type: "create_note", config: { projectId: theirs.id } }]),
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("someone else's automation never acts on my items", async () => {
    const owner = await createTestUser("auto-own");
    const other = await createTestUser("auto-peer");
    const id = await makeAutomation(other, whenCompleted([], [{ type: "notify", config: {} }]));
    const task = await seedTask(owner.id);
    await taskMutations.completeTask(owner.id, task.id);
    await pump();
    expect(await runsOf(id)).toHaveLength(0);
  });

  it("a run fails with a clear code when its project was deleted after it was saved", async () => {
    const who = await createTestUser("auto-gone-project");
    const project = await createProject(who.id, { name: "Soon gone" });
    const id = await makeAutomation(
      who,
      whenCompleted([], [{ type: "move_to_project", config: { projectId: project.id } }]),
    );
    await db.update(projects).set({ deletedAt: new Date() }).where(eq(projects.id, project.id));
    const task = await seedTask(who.id);
    await taskMutations.completeTask(who.id, task.id);
    await pump();
    const [run] = await runsOf(id);
    expect(run).toMatchObject({ status: "FAILED", errorCode: "PROJECT_GONE" });
    const steps = await db
      .select()
      .from(automationRunSteps)
      .where(eq(automationRunSteps.runId, run!.id));
    expect(steps.find((s) => s.kind === "ACTION")).toMatchObject({
      status: "FAILED",
      errorCode: "PROJECT_GONE",
    });
    const [row] = await db.select().from(automations).where(eq(automations.id, id));
    expect(row!.consecutiveFailures).toBe(1);
  });

  it("retry after fixing the automation moves the item", async () => {
    const who = await createTestUser("auto-retry");
    const gone = await createProject(who.id, { name: "Gone" });
    const fresh = await createProject(who.id, { name: "Fresh" });
    const id = await makeAutomation(
      who,
      whenCompleted([], [{ type: "move_to_project", config: { projectId: gone.id } }]),
    );
    await db.update(projects).set({ deletedAt: new Date() }).where(eq(projects.id, gone.id));
    const task = await seedTask(who.id);
    await taskMutations.completeTask(who.id, task.id);
    await pump();
    const [failed] = await runsOf(id);
    expect(failed!.status).toBe("FAILED");
    await updateAutomation(who.id, {
      id,
      definition: whenCompleted([], [{ type: "move_to_project", config: { projectId: fresh.id } }]),
    });
    await expect(retryRun(who.id, failed!.id)).rejects.toThrow(/turn the automation on/i);
    await previewAutomation(who.id, { id });
    await setAutomationEnabled(who.id, { id, enabled: true });
    await retryRun(who.id, failed!.id);
    await pump();
    const [after] = await runsOf(id);
    expect(after).toMatchObject({ status: "SUCCEEDED", automationVersion: 2 });
    const [moved] = await db.select().from(tasks).where(eq(tasks.id, task.id));
    expect(moved!.projectId).toBe(fresh.id);
  });
});

describe("approvals", () => {
  const askFirst = whenCompleted(
    [],
    [{ type: "create_note", config: { title: "After approval" }, requireApproval: true }],
  );

  it("pauses, then approving runs the step exactly once", async () => {
    const who = await createTestUser("auto-appr");
    const id = await makeAutomation(who, askFirst);
    const task = await seedTask(who.id);
    await taskMutations.completeTask(who.id, task.id);
    await pump();
    const [run] = await runsOf(id);
    expect(run!.status).toBe("WAITING_APPROVAL");
    expect(await db.select().from(notes).where(eq(notes.userId, who.id))).toHaveLength(0);
    const [approval] = await db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.userId, who.id));
    expect(approval).toMatchObject({
      status: "PENDING",
      requesterType: "AUTOMATION",
      requesterId: run!.id,
      riskClass: "LOCAL_REVERSIBLE",
    });
    expect(approval!.inputHash).toMatch(/^[0-9a-f]{64}$/);
    const [ask] = await db.select().from(notifications).where(eq(notifications.userId, who.id));
    expect(ask).toMatchObject({ kind: "AUTOMATION_APPROVAL", resourceId: id });

    await decideApproval(who.id, { id: approval!.id, decision: "APPROVED" });
    await expect(
      decideApproval(who.id, { id: approval!.id, decision: "APPROVED" }),
    ).rejects.toThrow(/already/i);
    await pump();
    expect((await runsOf(id))[0]!.status).toBe("SUCCEEDED");
    expect(await db.select().from(notes).where(eq(notes.userId, who.id))).toHaveLength(1);
  });

  it("rejecting cancels the rest", async () => {
    const who = await createTestUser("auto-reject");
    const id = await makeAutomation(who, askFirst);
    const task = await seedTask(who.id);
    await taskMutations.completeTask(who.id, task.id);
    await pump();
    const [approval] = await db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.userId, who.id));
    await decideApproval(who.id, { id: approval!.id, decision: "REJECTED" });
    await pump();
    expect((await runsOf(id))[0]).toMatchObject({
      status: "CANCELLED",
      skipReason: "APPROVAL_REJECTED",
    });
    expect(await db.select().from(notes).where(eq(notes.userId, who.id))).toHaveLength(0);
  });

  it("an unanswered approval expires and cancels the run", async () => {
    const who = await createTestUser("auto-expire");
    const id = await makeAutomation(who, askFirst);
    const task = await seedTask(who.id);
    await taskMutations.completeTask(who.id, task.id);
    await pump();
    await db
      .update(approvalRequests)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(approvalRequests.userId, who.id));
    expect(await expireApprovals(new Date())).toBeGreaterThanOrEqual(1);
    const [approval] = await db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.userId, who.id));
    expect(approval!.status).toBe("EXPIRED");
    expect((await runsOf(id))[0]).toMatchObject({
      status: "CANCELLED",
      skipReason: "APPROVAL_EXPIRED",
    });
    await expect(
      decideApproval(who.id, { id: approval!.id, decision: "APPROVED" }),
    ).rejects.toThrow(/already/i);
  });

  it("an approval for different input does not let the step run: a new request is made", async () => {
    const who = await createTestUser("auto-hash");
    const id = await makeAutomation(who, askFirst);
    const task = await seedTask(who.id);
    await taskMutations.completeTask(who.id, task.id);
    await pump();
    const [run] = await runsOf(id);
    // The approval on file belongs to other input (a changed action), though it says APPROVED.
    await db
      .update(approvalRequests)
      .set({ inputHash: "0".repeat(64), status: "APPROVED" })
      .where(eq(approvalRequests.userId, who.id));
    await db.update(automationRuns).set({ status: "QUEUED" }).where(eq(automationRuns.id, run!.id));
    const { runAutomationRun } = await import("@/modules/automations/runner");
    await runAutomationRun(run!.id, { attempt: 1, maxAttempts: 4 });
    expect(await db.select().from(notes).where(eq(notes.userId, who.id))).toHaveLength(0);
    const requests = await db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.userId, who.id));
    expect(requests).toHaveLength(2);
    expect(requests.filter((r) => r.status === "PENDING")).toHaveLength(1);
  });

  it("only the owner can answer", async () => {
    const who = await createTestUser("auto-owner");
    const stranger = await createTestUser("auto-stranger");
    await makeAutomation(who, askFirst);
    const task = await seedTask(who.id);
    await taskMutations.completeTask(who.id, task.id);
    await pump();
    const [approval] = await db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.userId, who.id));
    await expect(
      decideApproval(stranger.id, { id: approval!.id, decision: "APPROVED" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("schedule and manual runs", () => {
  const daily = {
    trigger: { type: "schedule", config: { frequency: "DAILY", time: "09:00" } },
    conditions: [],
    actions: [{ type: "create_note", config: { title: "Daily {{date}}" } }],
  };

  it("fires once per window even when two workers scan together", async () => {
    const who = await createTestUser("auto-sched");
    const id = await makeAutomation(who, daily);
    const [row] = await db.select().from(automations).where(eq(automations.id, id));
    expect(row!.nextRunAt).not.toBeNull();
    await db
      .update(automations)
      .set({ nextRunAt: new Date(Date.now() - 60_000) })
      .where(eq(automations.id, id));
    const [a, b] = await Promise.all([scanSchedules(new Date()), scanSchedules(new Date())]);
    expect(a.fired + b.fired).toBe(1);
    await scanSchedules(new Date());
    await pump();
    const runs = await runsOf(id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "SUCCEEDED", depth: 0 });
    expect(runs[0]!.scheduleWindow).toMatch(/^\d{4}-\d{2}-\d{2}T09:00$/);
    const [after] = await db.select().from(automations).where(eq(automations.id, id));
    expect(after!.nextRunAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it("skips a window more than an hour late", async () => {
    const who = await createTestUser("auto-missed");
    const id = await makeAutomation(who, daily);
    await db
      .update(automations)
      .set({ nextRunAt: new Date(Date.now() - 2 * 3_600_000) })
      .where(eq(automations.id, id));
    const out = await scanSchedules(new Date());
    expect(out.missed).toBeGreaterThanOrEqual(1);
    expect((await runsOf(id))[0]).toMatchObject({ status: "SKIPPED", skipReason: "MISSED_WINDOW" });
    expect(await db.select().from(notes).where(eq(notes.userId, who.id))).toHaveLength(0);
  });

  it("runs a manual automation on a chosen item, and refuses one that is not manual", async () => {
    const who = await createTestUser("auto-manual");
    const id = await makeAutomation(who, {
      trigger: { type: "manual", config: {} },
      conditions: [],
      actions: [{ type: "create_task", config: { title: "Follow up on {{task.title}}" } }],
    });
    const task = await seedTask(who.id, { title: "Call Sam" });
    const { runId } = await runAutomationNow(who.id, {
      id,
      subject: { type: "task", id: task.id },
    });
    await pump();
    const [run] = await db.select().from(automationRuns).where(eq(automationRuns.id, runId));
    expect(run).toMatchObject({ status: "SUCCEEDED", eventId: null });
    const made = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.userId, who.id), eq(tasks.title, "Follow up on Call Sam")));
    expect(made).toHaveLength(1);

    const other = await makeAutomation(who, whenCompleted([], [{ type: "notify", config: {} }]));
    await expect(runAutomationNow(who.id, { id: other })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    const stranger = await createTestUser("auto-manual-stranger");
    await expect(runAutomationNow(stranger.id, { id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("a manual automation that needs an item is skipped when none is chosen", async () => {
    const who = await createTestUser("auto-manual-none");
    const id = await makeAutomation(who, {
      trigger: { type: "manual", config: {} },
      conditions: [],
      actions: [{ type: "set_due", config: { mode: "NEXT_MONDAY" } }],
    });
    const { runId } = await runAutomationNow(who.id, { id });
    await pump();
    const [run] = await db.select().from(automationRuns).where(eq(automationRuns.id, runId));
    expect(run).toMatchObject({ status: "SKIPPED", skipReason: "SUBJECT_REQUIRED" });
  });
});

describe("limits", () => {
  it("turns an automation off and tells the owner when it runs too often", async () => {
    const who = await createTestUser("auto-cap");
    const id = await makeAutomation(who, whenCompleted([], [{ type: "notify", config: {} }]));
    const [a] = await db.select().from(automations).where(eq(automations.id, id));
    await db.insert(automationRuns).values(
      Array.from({ length: 60 }, () => ({
        automationId: id,
        automationVersion: 1,
        userId: who.id,
        correlationId: crypto.randomUUID(),
        definition: { trigger: a!.trigger, conditions: [], actions: a!.actions },
        status: "SUCCEEDED",
      })),
    );
    const task = await seedTask(who.id);
    await taskMutations.completeTask(who.id, task.id);
    await pump();
    const [row] = await db.select().from(automations).where(eq(automations.id, id));
    expect(row).toMatchObject({ enabled: false, disabledReason: "RATE_CAP" });
    const [note] = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, who.id), eq(notifications.kind, "AUTOMATION_DISABLED")));
    expect(note!.resourceId).toBe(id);
    expect((await runsOf(id)).at(-1)).toMatchObject({
      status: "CANCELLED",
      skipReason: "RATE_CAP",
    });
  });

  it("five failed runs in a row turn it off", async () => {
    const who = await createTestUser("auto-fail5");
    const project = await createProject(who.id, { name: "Doomed" });
    const id = await makeAutomation(
      who,
      whenCompleted([], [{ type: "move_to_project", config: { projectId: project.id } }]),
    );
    await db.update(projects).set({ deletedAt: new Date() }).where(eq(projects.id, project.id));
    for (let i = 0; i < 5; i++) {
      const t = await seedTask(who.id);
      await taskMutations.completeTask(who.id, t.id);
      await pump(3);
    }
    const [row] = await db.select().from(automations).where(eq(automations.id, id));
    expect(row).toMatchObject({
      enabled: false,
      disabledReason: "REPEATED_FAILURE",
      consecutiveFailures: 5,
    });
    expect(
      await db
        .select()
        .from(notifications)
        .where(
          and(eq(notifications.userId, who.id), eq(notifications.kind, "AUTOMATION_DISABLED")),
        ),
    ).toHaveLength(1);
  });

  it("an automation that is off runs nothing", async () => {
    const who = await createTestUser("auto-off");
    const id = await makeAutomation(who, whenCompleted([], [{ type: "notify", config: {} }]));
    await setAutomationEnabled(who.id, { id, enabled: false });
    const task = await seedTask(who.id);
    await taskMutations.completeTask(who.id, task.id);
    await pump();
    expect(await runsOf(id)).toHaveLength(0);
  });
});

describe("privacy", () => {
  it("run results, steps, summaries and audit rows hold no titles or text", async () => {
    const who = await createTestUser("auto-privacy");
    const secret = "Quarterly layoffs plan";
    const id = await makeAutomation(
      who,
      whenCompleted(
        [],
        [
          { type: "create_note", config: { title: "Notes on {{task.title}}" } },
          { type: "notify", config: {} },
        ],
      ),
    );
    const task = await seedTask(who.id, { title: secret });
    await taskMutations.completeTask(who.id, task.id);
    await pump();
    const [run] = await runsOf(id);
    expect(run!.status).toBe("SUCCEEDED");
    const steps = await db
      .select()
      .from(automationRunSteps)
      .where(eq(automationRunSteps.runId, run!.id));
    const effects = await db
      .select()
      .from(automationEffects)
      .where(eq(automationEffects.runId, run!.id));
    const audit = await db.select().from(auditLog).where(eq(auditLog.userId, who.id));
    const events = await db
      .select({ payload: domainEvents.payload })
      .from(domainEvents)
      .where(eq(domainEvents.ownerId, who.id));
    const stored = JSON.stringify({
      summary: run!.summary,
      error: run!.errorCode,
      steps,
      effects,
      audit,
      events,
    });
    expect(stored).not.toContain(secret);
    expect(stored).not.toContain("layoffs");
  });
});

describe("command menu pickers (V3 feature 11)", () => {
  it("lists only the person's own automations, by what the picker needs, at most 20", async () => {
    const mine = await createTestUser("pick-mine");
    const other = await createTestUser("pick-other");
    const manual = {
      trigger: { type: "manual", config: {} },
      conditions: [],
      actions: [{ type: "notify", config: {} }],
    };
    const runnable = await makeAutomation(mine, manual, { name: "Runnable" });
    const paused = await makeAutomation(mine, manual, { name: "Paused", enable: false });
    await makeAutomation(mine, whenCompleted([], [{ type: "notify", config: {} }]), {
      name: "On event",
    });
    await makeAutomation(other, manual, { name: "Theirs" });

    const names = async (kind: "run" | "enable" | "disable") =>
      (await listAutomationPicks(mine.id, kind)).map((p) => p.name).sort();
    // Run: on, and run by hand. Turn on: the ones that are off. Turn off: the ones that are on.
    expect(await names("run")).toEqual(["Runnable"]);
    expect(await names("enable")).toEqual(["Paused"]);
    expect(await names("disable")).toEqual(["On event", "Runnable"]);
    expect((await listAutomationPicks(mine.id, "run")).map((p) => p.id)).toEqual([runnable]);
    expect(paused).toBeTruthy();
    // Nothing of another person's, and nothing for someone with none.
    const nobody = await createTestUser("pick-none");
    expect(await listAutomationPicks(nobody.id, "disable")).toEqual([]);
  });
});
