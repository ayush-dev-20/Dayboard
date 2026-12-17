import { describe, expect, it } from "vitest";
import {
  CATALOGUE,
  EVENT_TYPES,
  MAX_EVENT_DEPTH,
  isEventType,
  type EventType,
} from "@/modules/events/catalogue";
import {
  causedBy,
  correlationIdFrom,
  currentEventContext,
  noteActor,
  withEventContext,
} from "@/modules/events/context";
import {
  DELIVERY_BACKOFF_MS,
  PermanentError,
  RetryableError,
  SkipDelivery,
  deliveryBackoffMs,
  errorCodeOf,
} from "@/modules/events/retry";

// V3 feature 07 §10, unit level: the catalogue is closed and holds no free text, the retry schedule, the error codes, and
// the ambient context that stamps correlation, actor, source and depth.

const A = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const B = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";
const NOW = "2026-12-17T10:00:00.000Z";

// One valid payload per event. A new event type without a fixture here fails the first test below.
const SAMPLES: Record<EventType, Record<string, unknown>> = {
  "task.created": { projectId: A, dueDate: "2026-12-20", priority: "HIGH", hasParent: false },
  "task.completed": { projectId: A, priority: "NONE", completedAt: NOW, recurring: true },
  "task.reopened": { projectId: A },
  "task.status_changed": { from: "PLANNED", to: "DONE", projectId: A },
  "task.due_changed": { from: "2026-12-20", to: "2026-12-21", projectId: A },
  "todo.completed": { projectId: A, completedAt: NOW },
  "note.created": { projectId: A, parentNoteId: B, fromTemplateId: B },
  "note.updated": { projectId: A },
  "project.created": {},
  "project.shared": { role: "EDITOR", granteeId: A },
  "comment.created": { threadId: A, targetType: "NOTE", targetId: B, mentions: [A, B] },
  "journal.entry_created": { journalDate: "2026-12-17" },
  "calendar.connected": { provider: "GOOGLE" },
  "automation.triggered": { automationId: A, runId: B },
};

describe("the catalogue", () => {
  it("has a valid sample for every event type, and says what each belongs to", () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...EVENT_TYPES].sort());
    for (const type of EVENT_TYPES) {
      expect(CATALOGUE[type].payload.safeParse(SAMPLES[type]).success, type).toBe(true);
      expect(CATALOGUE[type].schemaVersion).toBe(1);
    }
  });

  it("refuses an unknown type", () => {
    expect(isEventType("task.completed")).toBe(true);
    expect(isEventType("task.deleted")).toBe(false);
    expect(isEventType("toString")).toBe(false);
    expect(isEventType("__proto__")).toBe(false);
  });

  it("refuses an extra key rather than stripping it", () => {
    for (const type of EVENT_TYPES) {
      const result = CATALOGUE[type].payload.safeParse({ ...SAMPLES[type], title: "Secret plan" });
      expect(result.success, type).toBe(false);
    }
  });

  it("refuses a value of the wrong type", () => {
    expect(
      CATALOGUE["task.created"].payload.safeParse({ ...SAMPLES["task.created"], hasParent: "no" })
        .success,
    ).toBe(false);
    expect(
      CATALOGUE["task.created"].payload.safeParse({
        ...SAMPLES["task.created"],
        priority: "URGENT",
      }).success,
    ).toBe(false);
    expect(
      CATALOGUE["task.completed"].payload.safeParse({
        ...SAMPLES["task.completed"],
        completedAt: "yesterday",
      }).success,
    ).toBe(false);
    expect(
      CATALOGUE["comment.created"].payload.safeParse({
        ...SAMPLES["comment.created"],
        mentions: ["@bob"],
      }).success,
    ).toBe(false);
  });

  it("holds no free text: every text field refuses a title-like string", () => {
    const FREE_TEXT = "Quarterly plan for Acme Corp";
    let checked = 0;
    for (const type of EVENT_TYPES) {
      const sample = SAMPLES[type];
      for (const [key, value] of Object.entries(sample)) {
        const bad =
          typeof value === "string" ? FREE_TEXT : Array.isArray(value) ? [FREE_TEXT] : undefined;
        if (bad === undefined) continue;
        checked += 1;
        const result = CATALOGUE[type].payload.safeParse({ ...sample, [key]: bad });
        expect(result.success, `${type}.${key} accepted free text`).toBe(false);
      }
    }
    expect(checked).toBeGreaterThan(20);
  });
});

describe("delivery retry timing", () => {
  it("waits 1 min, 5 min, 30 min, 2 h, 6 h, and then keeps using the last", () => {
    expect(DELIVERY_BACKOFF_MS).toEqual([60_000, 300_000, 1_800_000, 7_200_000, 21_600_000]);
    expect([1, 2, 3, 4, 5].map(deliveryBackoffMs)).toEqual([...DELIVERY_BACKOFF_MS]);
    expect(deliveryBackoffMs(9)).toBe(21_600_000);
    expect(deliveryBackoffMs(0)).toBe(60_000);
  });
});

describe("consumer errors", () => {
  it("keep only a code, and unknown errors are UNEXPECTED without their text", () => {
    expect(errorCodeOf(new RetryableError("PROVIDER_DOWN"))).toBe("PROVIDER_DOWN");
    expect(errorCodeOf(new PermanentError("BAD_SHAPE"))).toBe("BAD_SHAPE");
    expect(errorCodeOf(new SkipDelivery("ACCESS_REVOKED"))).toBe("ACCESS_REVOKED");
    expect(errorCodeOf(new Error("Failed for ada@example.com while saving 'Secret plan'"))).toBe(
      "UNEXPECTED",
    );
    expect(errorCodeOf("a string")).toBe("UNEXPECTED");
  });

  it("refuses a code that is really a sentence", () => {
    expect(() => new RetryableError("the provider is down for Acme")).toThrow();
    expect(() => new PermanentError("x")).toThrow();
  });
});

describe("the event context", () => {
  it("is empty outside a request, job or run", () => {
    expect(currentEventContext()).toBeUndefined();
    expect(() => noteActor(A)).not.toThrow();
  });

  it("takes a request id when it is a UUID and makes a new one otherwise", () => {
    expect(correlationIdFrom(A.toUpperCase())).toBe(A);
    for (const bad of ["abc", "", null, undefined]) {
      const made = correlationIdFrom(bad);
      expect(made).toMatch(/^[0-9a-f-]{36}$/);
      expect(made).not.toBe(A);
    }
  });

  it("fills in the actor once, from the first person identified", () => {
    withEventContext({ correlationId: A, actorId: null, source: "USER", depth: 0 }, () => {
      noteActor(B);
      noteActor(A);
      expect(currentEventContext()).toMatchObject({ actorId: B, correlationId: A, source: "USER" });
    });
  });

  it("inherits what an inner context leaves out", () => {
    withEventContext({ correlationId: A, actorId: B, source: "SYNC", depth: 1 }, () => {
      withEventContext({ depth: 2 }, () => {
        expect(currentEventContext()).toMatchObject({
          correlationId: A,
          actorId: B,
          source: "SYNC",
          depth: 2,
        });
      });
      expect(currentEventContext()?.depth).toBe(1);
    });
  });

  it("traces an automation's work back to its event, one hop deeper", () => {
    const parent = { id: A, correlationId: B, depth: 1 };
    expect(causedBy(parent, "AUTOMATION:7")).toEqual({
      correlationId: B,
      causationId: A,
      depth: 2,
      source: "AUTOMATION:7",
      actorId: null,
    });
  });

  it("allows chains up to depth 3", () => {
    expect(MAX_EVENT_DEPTH).toBe(3);
  });
});
