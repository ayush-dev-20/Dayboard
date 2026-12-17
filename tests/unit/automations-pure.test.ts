import { describe, expect, it } from "vitest";
import { evaluateCondition, firstUnmet, type Subject } from "@/modules/automations/conditions";
import {
  ACTIONS,
  ACTION_LABELS,
  ACTION_TYPES,
  CONDITIONS,
  CONDITION_LABELS,
  NO_LABELS,
  TRIGGERS,
  TRIGGER_LABELS,
  describeAction,
  describeAutomation,
  normalizeDefinition,
  usesOnlyKnownPlaceholders,
  type ActionType,
} from "@/modules/automations/definitions";
import { ERROR_MESSAGES, SKIP_MESSAGES } from "@/modules/automations/messages";
import { applyAutomationText, plainValue } from "@/modules/automations/placeholders";
import { inputHash } from "@/modules/automations/hash";
import {
  MISSED_WINDOW_MS,
  isMissed,
  nextWindow,
  overRateCap,
  windowKey,
} from "@/modules/automations/schedule";

const ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const ID2 = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";

const task = (over: Partial<Subject> = {}): Subject => ({
  type: "task",
  id: ID,
  title: "Plan the Release",
  projectId: ID,
  projectName: "OZZI",
  tagIds: [ID2],
  priority: "HIGH",
  dueDate: "2026-03-30",
  ...over,
});

describe("the registry", () => {
  it("every trigger, condition and action has a label, and every action a risk class and a description", () => {
    for (const t of Object.keys(TRIGGERS)) expect(TRIGGER_LABELS).toHaveProperty(t);
    for (const c of Object.keys(CONDITIONS)) expect(CONDITION_LABELS).toHaveProperty(c);
    for (const a of ACTION_TYPES) {
      expect(ACTION_LABELS).toHaveProperty(a);
      expect(["READ_ONLY", "LOCAL_REVERSIBLE", "LOCAL_DESTRUCTIVE"]).toContain(ACTIONS[a].risk);
    }
    // Nothing destructive or external exists in this release.
    expect(ACTION_TYPES.every((a: ActionType) => ACTIONS[a].risk === "LOCAL_REVERSIBLE")).toBe(
      true,
    );
    expect(describeAction("notify", {}, NO_LABELS)).toBe("notify me");
  });

  const good = (extra: object = {}) => ({
    trigger: { type: "task.completed", config: {} },
    conditions: [],
    actions: [{ type: "notify", config: {} }],
    ...extra,
  });

  it("accepts a valid definition and fills in defaults", () => {
    const r = normalizeDefinition(
      good({ actions: [{ type: "create_note", config: { title: "Review {{task.title}}" } }] }),
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.actions[0]).toEqual({
        type: "create_note",
        config: { title: "Review {{task.title}}", useSubjectProject: false, linkToSubject: false },
        requireApproval: false,
      });
    }
  });

  it("refuses unknown keys, too many parts, no actions and unknown placeholders", () => {
    expect(normalizeDefinition(good({ actions: [] })).ok).toBe(false);
    expect(
      normalizeDefinition(good({ actions: Array(6).fill({ type: "notify", config: {} }) })).ok,
    ).toBe(false);
    expect(
      normalizeDefinition(
        good({ conditions: Array(6).fill({ type: "priority", config: { priority: "HIGH" } }) }),
      ).ok,
    ).toBe(false);
    expect(
      normalizeDefinition(good({ actions: [{ type: "notify", config: { url: "x" } }] })).ok,
    ).toBe(false);
    expect(
      normalizeDefinition(good({ actions: [{ type: "delete_everything", config: {} }] })).ok,
    ).toBe(false);
    expect(
      normalizeDefinition(
        good({ actions: [{ type: "create_task", config: { title: "{{task.secret}}" } }] }),
      ).ok,
    ).toBe(false);
    expect(
      normalizeDefinition(
        good({ conditions: [{ type: "title_contains", config: { text: "x".repeat(81) } }] }),
      ).ok,
    ).toBe(false);
    expect(
      normalizeDefinition(
        good({ actions: [{ type: "create_task", config: { title: "x".repeat(201) } }] }),
      ).ok,
    ).toBe(false);
  });

  it("keeps a condition to the kinds of item it can check", () => {
    const note = (c: object) =>
      normalizeDefinition({
        trigger: { type: "note.created", config: {} },
        conditions: [c],
        actions: [{ type: "notify", config: {} }],
      });
    expect(note({ type: "priority", config: { priority: "HIGH" } }).ok).toBe(false);
    expect(note({ type: "due_within", config: { days: 2 } }).ok).toBe(false);
    expect(note({ type: "title_contains", config: { text: "x" } }).ok).toBe(true);
  });

  it("a schedule has no conditions and no action on an item", () => {
    const schedule = { type: "schedule", config: { frequency: "DAILY", time: "09:00" } };
    expect(
      normalizeDefinition({
        trigger: schedule,
        conditions: [{ type: "priority", config: { priority: "LOW" } }],
        actions: [{ type: "notify", config: {} }],
      }).ok,
    ).toBe(false);
    expect(
      normalizeDefinition({
        trigger: schedule,
        conditions: [],
        actions: [{ type: "add_tag", config: { tagId: ID } }],
      }).ok,
    ).toBe(false);
    expect(
      normalizeDefinition({
        trigger: schedule,
        conditions: [],
        actions: [{ type: "create_note", config: { useSubjectProject: true } }],
      }).ok,
    ).toBe(false);
    expect(
      normalizeDefinition({
        trigger: schedule,
        conditions: [],
        actions: [{ type: "create_note", config: {} }],
      }).ok,
    ).toBe(true);
    expect(
      normalizeDefinition({
        trigger: { type: "schedule", config: { frequency: "WEEKLY", time: "09:00" } },
        conditions: [],
        actions: [{ type: "notify", config: {} }],
      }).ok,
    ).toBe(false);
  });

  it("only a task has a due date to set", () => {
    const def = (trigger: string) => ({
      trigger: { type: trigger, config: {} },
      conditions: [],
      actions: [{ type: "set_due", config: { mode: "NEXT_MONDAY" } }],
    });
    expect(normalizeDefinition(def("task.completed")).ok).toBe(true);
    expect(normalizeDefinition(def("note.created")).ok).toBe(false);
  });
});

describe("the preview sentence", () => {
  const labels = {
    project: (id: string) => (id === ID ? "OZZI" : undefined),
    tag: () => undefined,
    template: (id: string) => (id === ID2 ? "Review" : undefined),
  };
  it("reads as one plain sentence", () => {
    const r = normalizeDefinition({
      trigger: { type: "task.completed", config: {} },
      conditions: [{ type: "project", config: { mode: "IS", projectId: ID } }],
      actions: [
        {
          type: "create_note",
          config: { templateId: ID2, projectId: ID, title: "Review: {{task.title}}" },
        },
        { type: "notify", config: {}, requireApproval: true },
      ],
    });
    expect(r.ok && describeAutomation(r.value, labels)).toBe(
      "When a task is completed, if its project is “OZZI”, create a note from the “Review” template in “OZZI” titled “Review: {{task.title}}” and notify me (after you approve).",
    );
  });
  it("describes the schedules", () => {
    const sentence = (config: object) => {
      const r = normalizeDefinition({
        trigger: { type: "schedule", config },
        conditions: [],
        actions: [{ type: "notify", config: {} }],
      });
      return r.ok ? describeAutomation(r.value, NO_LABELS) : "";
    };
    expect(sentence({ frequency: "DAILY", time: "07:30" })).toBe(
      "When it is 07:30 every day, notify me.",
    );
    expect(sentence({ frequency: "WEEKLY", time: "09:00", weekday: 1 })).toBe(
      "When it is 09:00 every Monday, notify me.",
    );
  });
});

describe("placeholders", () => {
  const ctx = { day: "2026-03-30", taskTitle: "Ship it", taskProject: "OZZI" };
  it("fills the four names and leaves others alone", () => {
    expect(
      applyAutomationText(
        "{{task.title}} / {{task.project}} / {{day}} / {{date}} / {{other}}",
        ctx,
      ),
    ).toBe("Ship it / OZZI / Monday / 30 March 2026 / {{other}}");
  });
  it("is empty where there is no task, and inserts values as plain text", () => {
    expect(applyAutomationText("[{{task.title}}]", { day: "2026-03-30" })).toBe("[]");
    expect(
      applyAutomationText("{{task.title}}", { ...ctx, taskTitle: "$& <b>x</b> {{date}}" }),
    ).toBe("$& <b>x</b> {{date}}");
  });
  it("cuts a value to 200 characters and removes control characters", () => {
    expect(plainValue("a\nb\tc\u0000d")).toBe("a b c d");
    expect(
      applyAutomationText("{{task.title}}", { ...ctx, taskTitle: "x".repeat(500) }),
    ).toHaveLength(200);
  });
  it("knows which names are allowed", () => {
    expect(usesOnlyKnownPlaceholders("{{date}} {{task.title}}")).toBe(true);
    expect(usesOnlyKnownPlaceholders("{{ date }}")).toBe(false);
    expect(usesOnlyKnownPlaceholders("{{time}}")).toBe(false);
  });
});

describe("conditions", () => {
  it("project is / is not", () => {
    expect(evaluateCondition("project", { mode: "IS", projectId: ID }, task(), "2026-03-30")).toBe(
      true,
    );
    expect(evaluateCondition("project", { mode: "IS", projectId: ID2 }, task(), "2026-03-30")).toBe(
      false,
    );
    expect(
      evaluateCondition("project", { mode: "IS_NOT", projectId: ID2 }, task(), "2026-03-30"),
    ).toBe(true);
    expect(
      evaluateCondition(
        "project",
        { mode: "IS_NOT", projectId: ID },
        task({ projectId: null }),
        "2026-03-30",
      ),
    ).toBe(true);
  });
  it("tag, priority and title", () => {
    expect(evaluateCondition("tag", { tagId: ID2 }, task(), "2026-03-30")).toBe(true);
    expect(evaluateCondition("tag", { tagId: ID }, task(), "2026-03-30")).toBe(false);
    expect(evaluateCondition("priority", { priority: "HIGH" }, task(), "2026-03-30")).toBe(true);
    expect(evaluateCondition("priority", { priority: "LOW" }, task(), "2026-03-30")).toBe(false);
    expect(evaluateCondition("title_contains", { text: "RELEASE" }, task(), "2026-03-30")).toBe(
      true,
    );
    expect(evaluateCondition("title_contains", { text: "lunch" }, task(), "2026-03-30")).toBe(
      false,
    );
  });
  it("due within N days runs from today to today + N and excludes overdue and undated", () => {
    const due = (dueDate: string | null) =>
      evaluateCondition("due_within", { days: 2 }, task({ dueDate }), "2026-03-30");
    expect(due("2026-03-30")).toBe(true);
    expect(due("2026-04-01")).toBe(true);
    expect(due("2026-04-02")).toBe(false);
    expect(due("2026-03-29")).toBe(false);
    expect(due(null)).toBe(false);
  });
  it("a condition that cannot apply to a note does not hold", () => {
    expect(
      evaluateCondition("priority", { priority: "HIGH" }, task({ type: "note" }), "2026-03-30"),
    ).toBe(false);
  });
  it("names the first one that fails", () => {
    const list = [
      { type: "priority" as const, config: { priority: "HIGH" } },
      { type: "title_contains" as const, config: { text: "nope" } },
    ];
    expect(firstUnmet(list, task(), "2026-03-30")).toBe(1);
    expect(firstUnmet(list.slice(0, 1), task(), "2026-03-30")).toBeNull();
  });
});

describe("schedule windows", () => {
  const daily = { frequency: "DAILY" as const, time: "09:00" };
  it("finds the next window in the person's own time zone", () => {
    const after = new Date("2026-03-30T03:00:00Z"); // 08:30 in London (BST), 12:30 in Tokyo
    expect(nextWindow(daily, "Europe/London", after)).toEqual({
      at: new Date("2026-03-30T08:00:00Z"),
      window: "2026-03-30T09:00",
    });
    expect(nextWindow(daily, "Asia/Tokyo", after).window).toBe("2026-03-31T09:00");
  });
  it("a weekly window lands on the chosen weekday", () => {
    const monday = { frequency: "WEEKLY" as const, time: "09:00", weekday: 1 };
    expect(nextWindow(monday, "UTC", new Date("2026-03-30T10:00:00Z")).window).toBe(
      "2026-04-06T09:00",
    ); // 30 March 2026 is a Monday
    expect(nextWindow(monday, "UTC", new Date("2026-03-30T08:00:00Z")).window).toBe(
      "2026-03-30T09:00",
    );
  });
  it("keeps the local time across a daylight saving change", () => {
    // Clocks went forward in New York on 8 March 2026: 09:00 is 14:00Z before and 13:00Z after.
    expect(nextWindow(daily, "America/New_York", new Date("2026-03-07T20:00:00Z")).at).toEqual(
      new Date("2026-03-08T13:00:00Z"),
    );
    expect(nextWindow(daily, "America/New_York", new Date("2026-03-06T20:00:00Z")).at).toEqual(
      new Date("2026-03-07T14:00:00Z"),
    );
  });
  it("gives each window one key", () => {
    expect(windowKey(daily, "UTC", new Date("2026-03-30T09:00:00Z"))).toBe("2026-03-30T09:00");
  });
  it("a window more than an hour late is missed", () => {
    const at = new Date("2026-03-30T09:00:00Z");
    expect(isMissed(at, new Date(at.getTime() + MISSED_WINDOW_MS))).toBe(false);
    expect(isMissed(at, new Date(at.getTime() + MISSED_WINDOW_MS + 1))).toBe(true);
  });
  it("the rate caps are 60 an hour and 500 a day", () => {
    expect(overRateCap(59, 0)).toBe(false);
    expect(overRateCap(60, 0)).toBe(true);
    expect(overRateCap(0, 499)).toBe(false);
    expect(overRateCap(0, 500)).toBe(true);
  });
});

describe("the approval fingerprint", () => {
  const item = { type: "task", id: ID };
  it("is the same for the same input, whatever the key order", () => {
    expect(inputHash("create_note", { a: 1, b: { c: 2, d: 3 } }, item)).toBe(
      inputHash("create_note", { b: { d: 3, c: 2 }, a: 1 }, item),
    );
  });
  it("changes with the action, the settings or the item", () => {
    const base = inputHash("create_note", { title: "x" }, item);
    expect(inputHash("create_task", { title: "x" }, item)).not.toBe(base);
    expect(inputHash("create_note", { title: "y" }, item)).not.toBe(base);
    expect(inputHash("create_note", { title: "x" }, { type: "task", id: ID2 })).not.toBe(base);
    expect(inputHash("create_note", { title: "x" }, null)).not.toBe(base);
  });
});

describe("messages", () => {
  it("every skip and error code the engine writes has words, and none holds a name", () => {
    for (const code of [
      "CONDITIONS_NOT_MET",
      "ITEM_GONE",
      "DEPTH_LIMIT",
      "MISSED_WINDOW",
      "SUBJECT_REQUIRED",
      "AUTOMATION_OFF",
      "APPROVAL_REJECTED",
      "APPROVAL_EXPIRED",
      "RATE_CAP",
      "CANCELLED_BY_USER",
    ]) {
      expect(SKIP_MESSAGES[code]).toBeTruthy();
    }
    for (const code of [
      "PROJECT_GONE",
      "TEMPLATE_GONE",
      "TEMPLATE_INVALID",
      "TAG_GONE",
      "SUBTASK_PROJECT",
      "NOT_A_TASK",
      "RETRIES_EXHAUSTED",
      "INVALID_DEFINITION",
      "UNKNOWN",
    ]) {
      expect(ERROR_MESSAGES[code]).toBeTruthy();
    }
  });
});
