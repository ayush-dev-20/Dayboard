import { pgEnum } from "drizzle-orm/pg-core";

export const themeEnum = pgEnum("theme", ["light", "dark", "system"]);

// Shared with tasks (feature 02): `tasks.priority` uses the same enum.
export const taskPriorityEnum = pgEnum("task_priority", ["NONE", "LOW", "MEDIUM", "HIGH"]);

export const taskStatusEnum = pgEnum("task_status", [
  "INBOX",
  "PLANNED",
  "IN_PROGRESS",
  "WAITING",
  "DONE",
  "CANCELLED",
]);

export const projectStatusEnum = pgEnum("project_status", [
  "ACTIVE",
  "ON_HOLD",
  "COMPLETED",
  "ARCHIVED",
]);

// Colour tokens, never raw hex: they map to the `--tag-*` CSS variables (DESIGN.md).
export const colorTokenEnum = pgEnum("color_token", [
  "slate",
  "red",
  "amber",
  "green",
  "teal",
  "blue",
  "violet",
  "pink",
]);

export const inboxStatusEnum = pgEnum("inbox_status", ["OPEN", "CONVERTED", "ARCHIVED"]);

// The AI features (feature 05). Keys match `src/lib/ai/types.ts`.
export const aiFeatureEnum = pgEnum("ai_feature", [
  "EXTRACT_TASKS",
  "SUBTASKS",
  "SUMMARIZE_NOTE",
  "ACTION_ITEMS",
  "ASK",
  "DAILY",
  "OVERDUE_CLEANUP",
  "TASK_ASSIST",
  "CLASSIFY_INBOX",
  "GENERATE_CONTENT",
  "PLAN_DAY",
  "EDIT_SELECTION",
  // V2 feature 11: the assistant (one action per turn) and a question about selected text.
  "ASSISTANT",
  "ASK_SELECTION",
  // V2 feature 10: building the search index, and embedding a search query.
  "EMBED",
  "EMBED_QUERY",
  // V2 feature 13: speech to text (background, not counted) and the parse that follows it (one action).
  "TRANSCRIBE",
  "VOICE_PARSE",
  // V2 feature 15: the weekly review's suggestions.
  "WEEKLY_REVIEW",
  // V3 feature 01: a diagram drawn from a description, and a change to one the AI drew.
  "GENERATE_DIAGRAM",
  "REFINE_DIAGRAM",
  // V3 feature 09: one "Do this for me" run.
  "AGENT_RUN",
  // V3 feature 10: "Suggest memories from this note" (one AI action).
  "MEMORY_SUGGEST",
]);

export const aiUsageStatusEnum = pgEnum("ai_usage_status", [
  "SUCCESS",
  "PROVIDER_ERROR",
  "VALIDATION_ERROR",
  "RATE_LIMITED",
]);

// Saved views (V2 feature 06): which collection a view looks at, and how it shows it.
export const viewCollectionEnum = pgEnum("view_collection", ["TASKS", "TODOS", "NOTES"]);
export const viewTypeEnum = pgEnum("view_type", [
  "LIST",
  "TABLE",
  "BOARD",
  "CALENDAR",
  "GALLERY",
  "TREE",
]);

// Files (V2 feature 09): what an attachment belongs to, where it is in its life, and how a link
// preview turned out.
export const attachmentOwnerTypeEnum = pgEnum("attachment_owner_type", ["NOTE", "TASK", "PROJECT"]);
export const attachmentStatusEnum = pgEnum("attachment_status", [
  "PENDING",
  "READY",
  "REJECTED",
  "DELETED",
]);
export const linkPreviewStatusEnum = pgEnum("link_preview_status", ["OK", "FAILED", "BLOCKED"]);
