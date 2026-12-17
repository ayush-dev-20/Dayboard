import { addDays } from "@/lib/dates/calendar";
import { CONDITIONS, conditionConfig, type ConditionType } from "./definitions";

// Whether an item meets a condition (V3 feature 08 §2). Pure: the caller loads the item fresh by id, with the owner's
// scope, and passes it in with the person's "today". An event carries no titles, so nothing here ever comes from an event.

export type Subject = {
  type: "task" | "note";
  id: string;
  title: string;
  projectId: string | null;
  projectName: string | null;
  tagIds: string[];
  /** Tasks only. */
  priority?: string;
  dueDate?: string | null;
};

export function evaluateCondition(
  type: ConditionType,
  rawConfig: unknown,
  subject: Subject,
  today: string,
): boolean {
  if (!(CONDITIONS[type].appliesTo as readonly string[]).includes(subject.type)) return false;
  switch (type) {
    case "project": {
      const c = conditionConfig("project", rawConfig);
      return c.mode === "IS"
        ? subject.projectId === c.projectId
        : subject.projectId !== c.projectId;
    }
    case "tag": {
      const c = conditionConfig("tag", rawConfig);
      return subject.tagIds.includes(c.tagId);
    }
    case "priority": {
      const c = conditionConfig("priority", rawConfig);
      return subject.priority === c.priority;
    }
    case "title_contains": {
      const c = conditionConfig("title_contains", rawConfig);
      return subject.title.toLowerCase().includes(c.text.toLowerCase());
    }
    case "due_within": {
      const c = conditionConfig("due_within", rawConfig);
      // From today through today + N. Overdue and undated items do not match.
      if (!subject.dueDate) return false;
      return subject.dueDate >= today && subject.dueDate <= addDays(today, c.days);
    }
  }
}

/** The first condition that fails, or null when all hold. */
export function firstUnmet(
  conditions: { type: ConditionType; config: unknown }[],
  subject: Subject,
  today: string,
): number | null {
  for (const [i, c] of conditions.entries()) {
    if (!evaluateCondition(c.type, c.config, subject, today)) return i;
  }
  return null;
}
