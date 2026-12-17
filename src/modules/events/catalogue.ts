import { z } from "zod";
import { TASK_PRIORITIES, TASK_STATUSES } from "@/lib/tasks/status";

// The closed catalogue of domain events (V3 feature 07 §3). Adding an event means adding its schema here: `emit` refuses
// an unknown type, and refuses a payload with a key that is not listed (strict objects, nothing is stripped).
//
// A payload holds ids and small facts, never a title, text, comment body or file name. Build fields only from the
// helpers below (an id, a date, a time, or one of a fixed set of words); a test feeds free text into every field and
// expects each to be refused, so a free-text field cannot be added by accident.

const id = z.uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const isoTime = z.iso.datetime();
const optId = id.optional();

export const ENTITY_TYPES = [
  "task",
  "todo",
  "note",
  "project",
  "comment",
  "account",
  "automation",
] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

const status = z.enum(TASK_STATUSES);
const priority = z.enum(TASK_PRIORITIES);

function event<S extends z.ZodType>(entity: EntityType, payload: S, schemaVersion = 1) {
  return { entity, schemaVersion, payload };
}

export const CATALOGUE = {
  "task.created": event(
    "task",
    z.strictObject({
      projectId: optId,
      dueDate: isoDate.optional(),
      priority,
      hasParent: z.boolean(),
    }),
  ),
  "task.completed": event(
    "task",
    z.strictObject({
      projectId: optId,
      priority,
      completedAt: isoTime,
      recurring: z.boolean(),
    }),
  ),
  "task.reopened": event("task", z.strictObject({ projectId: optId })),
  "task.status_changed": event(
    "task",
    z.strictObject({ from: status, to: status, projectId: optId }),
  ),
  "task.due_changed": event(
    "task",
    z.strictObject({ from: isoDate.optional(), to: isoDate.optional(), projectId: optId }),
  ),
  "todo.completed": event("todo", z.strictObject({ projectId: optId, completedAt: isoTime })),
  "note.created": event(
    "note",
    z.strictObject({ projectId: optId, parentNoteId: optId, fromTemplateId: optId }),
  ),
  // Coalesced: at most one per note per five minutes (see `emit`).
  "note.updated": event("note", z.strictObject({ projectId: optId })),
  "project.created": event("project", z.strictObject({})),
  "project.shared": event(
    "project",
    z.strictObject({ role: z.enum(["EDITOR", "COMMENTER", "VIEWER"]), granteeId: id }),
  ),
  "comment.created": event(
    "comment",
    z.strictObject({
      threadId: id,
      targetType: z.enum(["NOTE", "TASK"]),
      targetId: id,
      mentions: z.array(id).max(50),
    }),
  ),
  "journal.entry_created": event("note", z.strictObject({ journalDate: isoDate })),
  "calendar.connected": event("account", z.strictObject({ provider: z.enum(["GOOGLE"]) })),
  // Feature 08 emits this; nothing does yet. Kept so the catalogue does not change under it.
  "automation.triggered": event("automation", z.strictObject({ automationId: id, runId: id })),
} as const;

export type EventType = keyof typeof CATALOGUE;
export const EVENT_TYPES = Object.keys(CATALOGUE) as EventType[];
export type PayloadOf<T extends EventType> = z.input<(typeof CATALOGUE)[T]["payload"]>;

export function isEventType(value: string): value is EventType {
  return Object.hasOwn(CATALOGUE, value);
}

/** The largest automation/agent chain an event may belong to (V3 feature 07 §6). */
export const MAX_EVENT_DEPTH = 3;
