// Shared names for the AI layer. Safe to import from client code: no secrets, no server-only.

export const AI_FEATURES = [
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
  // V2 feature 11.
  "ASSISTANT",
  "ASK_SELECTION",
  // V2 feature 10: indexing (background, not counted as a person's AI action) and a search query.
  "EMBED",
  "EMBED_QUERY",
  // V2 feature 13: a recording is transcribed (not counted) and then parsed (the one counted action).
  "TRANSCRIBE",
  "VOICE_PARSE",
  // V2 feature 15: the weekly review's suggestions (one AI action).
  "WEEKLY_REVIEW",
  // V3 feature 01: a diagram drawn from a description (one AI action), and a change to one the AI drew.
  "GENERATE_DIAGRAM",
  "REFINE_DIAGRAM",
  // V3 feature 09: one "Do this for me" run (one AI action; the tool loop is one provider call).
  "AGENT_RUN",
  // V3 feature 10: "Suggest memories from this note" (one AI action).
  "MEMORY_SUGGEST",
] as const;
export type AIFeature = (typeof AI_FEATURES)[number];

/** `main` is the default model; `fast` is the cheaper one for short, simple jobs. */
export type ModelTier = "main" | "fast";

export type TokenUsage = { inputTokens?: number; outputTokens?: number };

export const TASK_ASSIST_MODES = [
  "REWRITE_DESCRIPTION",
  "CLARIFY",
  "ESTIMATE",
  "NEXT_STEPS",
] as const;
export type TaskAssistMode = (typeof TASK_ASSIST_MODES)[number];

export const GENERATE_LENGTHS = ["SHORT", "STANDARD", "DETAILED"] as const;
export type GenerateLength = (typeof GENERATE_LENGTHS)[number];

// `CUSTOM` is "Update with AI" (V2 feature 11 §6B): the person writes the instruction.
export const EDIT_MODES = ["IMPROVE", "SHORTEN", "FIX_GRAMMAR", "CONTINUE", "CUSTOM"] as const;
export type EditMode = (typeof EDIT_MODES)[number];

/** What a day-plan row is: an ordinary task, a todo, or a sticky note (which is a task that lives on a drawing). */
export type PlanItemKind = "task" | "todo" | "sticky";

/**
 * One item in a streamed day plan. Everything but `reason` comes from our own data, not the model. `taskId` is the id of
 * the item whatever its kind (ids never collide); the name stays so the stream keeps its shape.
 */
export type PlanProposal = {
  kind: PlanItemKind;
  taskId: string;
  title: string;
  emoji: string | null;
  /** "YYYY-MM-DD" or null. */
  dueDate: string | null;
  priority: "NONE" | "LOW" | "MEDIUM" | "HIGH";
  project: string | null;
  /** The drawing a sticky note is on, for the row's subtitle. Null for tasks and todos. */
  canvas?: string | null;
  reason: string;
};

/** Events on the streamed routes, one JSON object per line. */
export type StreamEvent =
  | { type: "text"; delta: string }
  | { type: "sources"; sources: AskSource[]; quotes: string[] }
  // V3 feature 10: the memories this answer used (ids only).
  | { type: "memories"; ids: string[] }
  /** Generate: the suggested note title, sent once, before the body. */
  | { type: "title"; text: string }
  /** Plan my day: the one-sentence summary, then one proposal per valid task. */
  | { type: "summary"; text: string }
  | { type: "proposal"; item: PlanProposal }
  /** The assistant is using a tool: a quiet "Searching your workspace…" line (feature 11 §4). */
  | { type: "tool"; name: string; status: "start" | "done" }
  /** The assistant proposes changes. Nothing is written until the person confirms (feature 11 §5). */
  | { type: "assistant-proposal"; proposal: import("./assistant-types").Proposal }
  | { type: "error"; message: string; code: string }
  | { type: "done" };

export type AskSource = {
  /** "S1" … "S12", as cited in the answer text. */
  label: string;
  type: "task" | "todo" | "note" | "project" | "tag";
  id: string;
  title: string;
  href: string;
  /**
   * Why the assistant had this item (feature 11 §4): recorded by the server from the search and the
   * tools, never written by the model.
   */
  reasons?: import("./assistant-types").SourceReasons;
};

export const NOTHING_FOUND_TEXT = "I couldn't find anything about that in your workspace.";
