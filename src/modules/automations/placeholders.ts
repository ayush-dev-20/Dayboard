import { journalDateLabel, weekdayName } from "@/lib/dates/journal";
import { TEXT_PATTERN_MAX } from "./definitions";

// Automation placeholders (V3 feature 08 §2): `{{task.title}}`, `{{task.project}}`, `{{date}}` and `{{day}}`. Plain text
// replacement, like feature 03's: a function replacement (the value is inserted as typed, whatever it holds), each value cut to
// 200 characters with control characters removed, a name that is not one of the four is left alone, and `{{task.*}}` is
// empty where there is no task. Never throws.

export type AutomationPlaceholderContext = {
  /** The person's day, "YYYY-MM-DD". */
  day: string;
  taskTitle?: string | null;
  taskProject?: string | null;
};

const PATTERN = /\{\{(task\.title|task\.project|date|day)\}\}/g;
// Control characters (including line breaks and tabs) become a space.
const CONTROL = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]+", "g");

export function plainValue(value: string | null | undefined): string {
  return (value ?? "").replace(CONTROL, " ").trim().slice(0, TEXT_PATTERN_MAX);
}

export function applyAutomationText(pattern: string, ctx: AutomationPlaceholderContext): string {
  try {
    const out = pattern.replace(PATTERN, (_m, name: string) => {
      switch (name) {
        case "task.title":
          return plainValue(ctx.taskTitle);
        case "task.project":
          return plainValue(ctx.taskProject);
        case "date":
          return journalDateLabel(ctx.day);
        default:
          return weekdayName(ctx.day);
      }
    });
    return out.slice(0, TEXT_PATTERN_MAX).trim();
  } catch {
    return pattern.slice(0, TEXT_PATTERN_MAX);
  }
}
