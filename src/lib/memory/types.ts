// Shared, client-safe names and limits for memory (V3 feature 10). No secrets, no server-only imports.

export const MEMORY_CATEGORIES = [
  "WORK_STYLE",
  "PROJECTS",
  "PEOPLE",
  "PREFERENCES",
  "ROUTINES",
  "OTHER",
] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<MemoryCategory, string> = {
  WORK_STYLE: "Work style",
  PROJECTS: "Projects",
  PEOPLE: "People",
  PREFERENCES: "Preferences",
  ROUTINES: "Routines",
  OTHER: "Other",
};

export const CATEGORY_HINTS: Record<MemoryCategory, string> = {
  WORK_STYLE: "How and when you like to work",
  PROJECTS: "What your projects are called and what they are for",
  PEOPLE: "Who people are and how you work with them",
  PREFERENCES: "Formats, tone and other likes",
  ROUTINES: "Things you do regularly",
  OTHER: "Anything else worth keeping",
};

export type MemoryOrigin = "MANUAL" | "CHAT" | "SUGGESTION";
export type MemoryState = "SUGGESTED" | "APPROVED";
export type MemorySourceType = "NOTE" | "TASK" | "PROJECT" | "CHAT" | "MANUAL";

/** Memories per person. Over it, adding one is `QUOTA_EXCEEDED`. */
export const MEMORY_LIMIT = 100;
export const MEMORY_MAX_CHARS = 300;
export const MEMORY_MAX_SOURCES = 5;
export const SOURCE_TITLE_MAX = 120;
/** What one prompt may carry. */
export const PROMPT_MEMORY_COUNT = 20;
export const PROMPT_MEMORY_CHARS = 1500;
export const MAX_SUGGESTIONS = 5;

/** Plain text only: control characters out, runs of whitespace into one space, trimmed, cut to the limit. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

export function cleanMemoryText(raw: string): string {
  return raw.replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, MEMORY_MAX_CHARS).trim();
}

/** "Likely" / "Maybe" for a suggestion's confidence; words, never a number or a colour alone. */
export function confidenceWord(confidence: number | null): "Likely" | "Maybe" | null {
  if (confidence === null) return null;
  return confidence >= 0.6 ? "Likely" : "Maybe";
}

export const MEMORY_FORGET_UNDO_MS = 10_000;
