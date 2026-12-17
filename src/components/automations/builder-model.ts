import {
  ACTIONS,
  CONDITIONS,
  TRIGGERS,
  type ActionType,
  type ConditionType,
  type TriggerType,
  type StoredDefinition,
} from "@/modules/automations/definitions";
import type { BuilderChoices } from "@/modules/automations/queries";

// The builder's working copy of an automation (V3 feature 08 §7). Plain objects in the shapes the server validates; a row
// the person has not finished (a project not chosen yet) is kept as it is and the server says what is missing on Save.

export type DraftPart = { type: string; config: Record<string, unknown> };
export type DraftAction = DraftPart & { requireApproval: boolean };
export type Draft = {
  name: string;
  trigger: DraftPart;
  conditions: DraftPart[];
  actions: DraftAction[];
};

export const draftFrom = (name: string, d: StoredDefinition): Draft => ({
  name,
  trigger: { type: d.trigger.type, config: { ...d.trigger.config } },
  conditions: d.conditions.map((c) => ({ type: c.type, config: { ...c.config } })),
  actions: d.actions.map((a) => ({
    type: a.type,
    config: { ...a.config },
    requireApproval: a.requireApproval,
  })),
});

export const definitionOf = (d: Draft) => ({
  trigger: d.trigger,
  conditions: d.conditions,
  actions: d.actions,
});

export function defaultTrigger(type: TriggerType): DraftPart {
  return {
    type,
    config: type === "schedule" ? { frequency: "DAILY", time: "09:00" } : {},
  };
}

export function defaultCondition(type: ConditionType, choices: BuilderChoices): DraftPart {
  switch (type) {
    case "project":
      return { type, config: { mode: "IS", projectId: choices.projects[0]?.id ?? "" } };
    case "tag":
      return { type, config: { tagId: choices.tags[0]?.id ?? "" } };
    case "priority":
      return { type, config: { priority: "HIGH" } };
    case "title_contains":
      return { type, config: { text: "" } };
    case "due_within":
      return { type, config: { days: 3 } };
  }
}

export function defaultAction(type: ActionType, choices: BuilderChoices): DraftAction {
  const base = { requireApproval: false };
  switch (type) {
    case "create_note":
      return { type, config: { useSubjectProject: false, linkToSubject: false }, ...base };
    case "create_task":
      return { type, config: { title: "", useSubjectProject: false }, ...base };
    case "add_tag":
      return { type, config: { tagId: choices.tags[0]?.id ?? "" }, ...base };
    case "move_to_project":
      return { type, config: { projectId: choices.projects[0]?.id ?? "" }, ...base };
    case "set_due":
      return { type, config: { mode: "IN_DAYS", days: 1 }, ...base };
    case "notify":
      return { type, config: {}, ...base };
  }
}

/** The conditions a trigger can use (a schedule has no item to check). */
export function conditionsFor(trigger: string): ConditionType[] {
  const spec = TRIGGERS[trigger as TriggerType];
  if (!spec || trigger === "schedule") return [];
  return (Object.keys(CONDITIONS) as ConditionType[]).filter((c) =>
    spec.subject ? (CONDITIONS[c].appliesTo as readonly string[]).includes(spec.subject) : true,
  );
}

/** The actions a trigger can use. */
export function actionsFor(trigger: string): ActionType[] {
  const spec = TRIGGERS[trigger as TriggerType];
  return (Object.keys(ACTIONS) as ActionType[]).filter((a) => {
    const action = ACTIONS[a];
    if (trigger === "schedule" && action.needsSubject) return false;
    if ("subjectOnly" in action && spec?.subject && spec.subject !== action.subjectOnly)
      return false;
    return true;
  });
}

export const hasSubject = (trigger: string) => TRIGGERS[trigger as TriggerType]?.subject ?? null;
