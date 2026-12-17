import { z } from "zod";
import { TASK_PRIORITIES } from "@/lib/tasks/status";

// The fixed registry of what an automation can be (V3 feature 08 §2, docs/decisions/0021). Pure and free of the database, so
// the builder in the browser and the server read the same definitions. Every trigger, condition and action has a Zod config
// schema, a `describe` that builds its preview sentence, and (for actions) a risk class. Nothing free-form is stored: a
// definition is validated JSON, and it is validated again every time it is loaded.

export const MAX_ACTIONS = 5;
export const MAX_CONDITIONS = 5;
export const MAX_LIVE_AUTOMATIONS = 20;
export const NAME_MAX = 120;
export const TEXT_PATTERN_MAX = 200;
export const CONTAINS_MAX = 80;

const id = z.uuid();
const priority = z.enum(TASK_PRIORITIES);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const days = z.number().int().min(0).max(365);
const pattern = z.string().trim().min(1).max(TEXT_PATTERN_MAX);

export type SubjectType = "task" | "note";

/** The words an automation's text can use. `{{task.*}}` is empty where there is no task. */
export const AUTOMATION_PLACEHOLDERS = ["task.title", "task.project", "date", "day"] as const;
const PLACEHOLDER_USE = /\{\{([^{}]*)\}\}/g;

/** True when every `{{...}}` in the text is one of the four names. */
export function usesOnlyKnownPlaceholders(text: string): boolean {
  for (const match of text.matchAll(PLACEHOLDER_USE)) {
    if (!(AUTOMATION_PLACEHOLDERS as readonly string[]).includes(match[1]!)) return false;
  }
  return true;
}
const patternText = pattern.refine(
  usesOnlyKnownPlaceholders,
  "Use only {{task.title}}, {{task.project}}, {{date}} or {{day}}.",
);

// ---- Triggers --------------------------------------------------------------------------------------------------------

const none = z.strictObject({});
export const scheduleConfig = z.strictObject({
  frequency: z.enum(["DAILY", "WEEKLY"]),
  time,
  // 1 = Monday .. 7 = Sunday. Required for a weekly schedule.
  weekday: z.number().int().min(1).max(7).optional(),
});
export type ScheduleConfig = z.infer<typeof scheduleConfig>;

export const TRIGGERS = {
  "task.completed": { config: none, subject: "task", event: "task.completed" },
  "task.created": { config: none, subject: "task", event: "task.created" },
  "note.created": { config: none, subject: "note", event: "note.created" },
  schedule: { config: scheduleConfig, subject: null, event: null },
  manual: { config: none, subject: null, event: null },
} as const;
export type TriggerType = keyof typeof TRIGGERS;
export const TRIGGER_TYPES = Object.keys(TRIGGERS) as TriggerType[];

export const TRIGGER_LABELS: Record<TriggerType, string> = {
  "task.completed": "A task is completed",
  "task.created": "A task is created",
  "note.created": "A note is created",
  schedule: "On a schedule",
  manual: "I run it myself",
};

const WEEKDAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

// ---- Conditions ------------------------------------------------------------------------------------------------------

export const CONDITIONS = {
  project: {
    config: z.strictObject({ mode: z.enum(["IS", "IS_NOT"]), projectId: id }),
    appliesTo: ["task", "note"],
  },
  tag: { config: z.strictObject({ tagId: id }), appliesTo: ["task", "note"] },
  priority: { config: z.strictObject({ priority }), appliesTo: ["task"] },
  title_contains: {
    config: z.strictObject({ text: z.string().trim().min(1).max(CONTAINS_MAX) }),
    appliesTo: ["task", "note"],
  },
  due_within: { config: z.strictObject({ days }), appliesTo: ["task"] },
} as const;
export type ConditionType = keyof typeof CONDITIONS;
export const CONDITION_TYPES = Object.keys(CONDITIONS) as ConditionType[];

export const CONDITION_LABELS: Record<ConditionType, string> = {
  project: "Project",
  tag: "Has tag",
  priority: "Priority",
  title_contains: "Title contains",
  due_within: "Due within",
};

// ---- Actions ---------------------------------------------------------------------------------------------------------

export const ACTIONS = {
  create_note: {
    config: z.strictObject({
      templateId: id.optional(),
      title: patternText.optional(),
      projectId: id.optional(),
      useSubjectProject: z.boolean().default(false),
      linkToSubject: z.boolean().default(false),
    }),
    needsSubject: false,
    risk: "LOCAL_REVERSIBLE",
  },
  create_task: {
    config: z.strictObject({
      title: patternText,
      projectId: id.optional(),
      useSubjectProject: z.boolean().default(false),
      dueInDays: days.optional(),
      priority: priority.optional(),
    }),
    needsSubject: false,
    risk: "LOCAL_REVERSIBLE",
  },
  add_tag: { config: z.strictObject({ tagId: id }), needsSubject: true, risk: "LOCAL_REVERSIBLE" },
  move_to_project: {
    config: z.strictObject({ projectId: id }),
    needsSubject: true,
    risk: "LOCAL_REVERSIBLE",
  },
  set_due: {
    config: z.discriminatedUnion("mode", [
      z.strictObject({ mode: z.literal("IN_DAYS"), days }),
      z.strictObject({ mode: z.literal("NEXT_MONDAY") }),
    ]),
    needsSubject: true,
    // Only a task has a due date.
    subjectOnly: "task",
    risk: "LOCAL_REVERSIBLE",
  },
  notify: { config: none, needsSubject: false, risk: "LOCAL_REVERSIBLE" },
} as const;
export type ActionType = keyof typeof ACTIONS;
export const ACTION_TYPES = Object.keys(ACTIONS) as ActionType[];
export type Risk = (typeof ACTIONS)[ActionType]["risk"];

export const ACTION_LABELS: Record<ActionType, string> = {
  create_note: "Create a note",
  create_task: "Create a task",
  add_tag: "Add a tag",
  move_to_project: "Move to a project",
  set_due: "Set the due date",
  notify: "Notify me",
};

// ---- The whole definition --------------------------------------------------------------------------------------------

const triggerSchema = z.object({ type: z.enum(TRIGGER_TYPES), config: z.unknown() });
const conditionSchema = z.object({ type: z.enum(CONDITION_TYPES), config: z.unknown() });
const actionSchema = z.object({
  type: z.enum(ACTION_TYPES),
  config: z.unknown(),
  requireApproval: z.boolean().default(false),
});

export const definitionSchema = z
  .object({
    trigger: triggerSchema,
    conditions: z.array(conditionSchema).max(MAX_CONDITIONS),
    actions: z.array(actionSchema).min(1, "Add at least one action.").max(MAX_ACTIONS),
  })
  .superRefine((def, ctx) => {
    const trigger = def.trigger;
    const spec = TRIGGERS[trigger.type];
    const t = spec.config.safeParse(trigger.config);
    if (!t.success)
      ctx.addIssue({
        code: "custom",
        path: ["trigger", "config"],
        message: "Check the trigger's settings.",
      });
    if (trigger.type === "schedule" && t.success) {
      const config = t.data as ScheduleConfig;
      if (config.frequency === "WEEKLY" && !config.weekday)
        ctx.addIssue({
          code: "custom",
          path: ["trigger", "config", "weekday"],
          message: "Choose a day of the week.",
        });
    }
    def.conditions.forEach((c, i) => {
      const parsed = CONDITIONS[c.type].config.safeParse(c.config);
      if (!parsed.success)
        ctx.addIssue({ code: "custom", path: ["conditions", i], message: "Check this condition." });
      if (trigger.type === "schedule")
        ctx.addIssue({
          code: "custom",
          path: ["conditions", i],
          message: "A schedule has no item to check. Remove this condition.",
        });
      else if (
        spec.subject &&
        !(CONDITIONS[c.type].appliesTo as readonly string[]).includes(spec.subject)
      )
        ctx.addIssue({
          code: "custom",
          path: ["conditions", i],
          message: `This condition does not apply to ${spec.subject === "note" ? "a note" : "a task"}.`,
        });
    });
    def.actions.forEach((a, i) => {
      const action = ACTIONS[a.type];
      const parsed = action.config.safeParse(a.config);
      if (!parsed.success)
        ctx.addIssue({ code: "custom", path: ["actions", i], message: "Check this action." });
      if (action.needsSubject && trigger.type === "schedule")
        ctx.addIssue({
          code: "custom",
          path: ["actions", i],
          message: "A schedule has no item to change. Use an action that creates something.",
        });
      if ("subjectOnly" in action && spec.subject && spec.subject !== action.subjectOnly)
        ctx.addIssue({
          code: "custom",
          path: ["actions", i],
          message: "Only a task has a due date.",
        });
      if (
        parsed.success &&
        "useSubjectProject" in (parsed.data as object) &&
        (parsed.data as { useSubjectProject?: boolean }).useSubjectProject &&
        trigger.type === "schedule"
      )
        ctx.addIssue({
          code: "custom",
          path: ["actions", i],
          message: "A schedule has no item to take a project from.",
        });
      if (
        parsed.success &&
        a.type === "create_note" &&
        (parsed.data as { linkToSubject?: boolean }).linkToSubject &&
        spec.subject !== "task" &&
        trigger.type !== "manual"
      )
        ctx.addIssue({
          code: "custom",
          path: ["actions", i],
          message: "Only a task can be linked.",
        });
    });
  });

export type Definition = z.input<typeof definitionSchema>;

/** The parsed config of a stored trigger, condition or action (defaults filled in). Throws if it is not valid. */
export function triggerConfig<T extends TriggerType>(
  type: T,
  config: unknown,
): z.output<(typeof TRIGGERS)[T]["config"]> {
  return TRIGGERS[type].config.parse(config) as z.output<(typeof TRIGGERS)[T]["config"]>;
}
export function conditionConfig<T extends ConditionType>(
  type: T,
  config: unknown,
): z.output<(typeof CONDITIONS)[T]["config"]> {
  return CONDITIONS[type].config.parse(config) as z.output<(typeof CONDITIONS)[T]["config"]>;
}
export function actionConfig<T extends ActionType>(
  type: T,
  config: unknown,
): z.output<(typeof ACTIONS)[T]["config"]> {
  return ACTIONS[type].config.parse(config) as z.output<(typeof ACTIONS)[T]["config"]>;
}

// ---- Describe: the preview sentence ----------------------------------------------------------------------------------

/** Looks up a name for the preview. A missing one reads as a general word, never as an id. */
export type Labels = {
  project: (id: string) => string | undefined;
  tag: (id: string) => string | undefined;
  template: (id: string) => string | undefined;
};
const quoted = (value: string | undefined, fallback: string) => (value ? `“${value}”` : fallback);

export function describeTrigger(type: TriggerType, config: unknown): string {
  switch (type) {
    case "task.completed":
      return "a task is completed";
    case "task.created":
      return "a task is created";
    case "note.created":
      return "a note is created";
    case "manual":
      return "I run it";
    case "schedule": {
      const c = scheduleConfig.safeParse(config);
      if (!c.success) return "it is time";
      return c.data.frequency === "DAILY"
        ? `it is ${c.data.time} every day`
        : `it is ${c.data.time} every ${WEEKDAY_NAMES[(c.data.weekday ?? 1) - 1]}`;
    }
  }
}

export function describeCondition(type: ConditionType, config: unknown, labels: Labels): string {
  const parsed = CONDITIONS[type].config.safeParse(config);
  if (!parsed.success) return "a condition holds";
  const c = parsed.data as Record<string, string | number>;
  switch (type) {
    case "project":
      return `its project ${c.mode === "IS" ? "is" : "is not"} ${quoted(labels.project(String(c.projectId)), "a project")}`;
    case "tag":
      return `it has the tag ${quoted(labels.tag(String(c.tagId)), "a tag")}`;
    case "priority":
      return `its priority is ${String(c.priority).toLowerCase()}`;
    case "title_contains":
      return `its title contains “${String(c.text)}”`;
    case "due_within":
      return `it is due within ${c.days} ${c.days === 1 ? "day" : "days"}`;
  }
}

export function describeAction(type: ActionType, config: unknown, labels: Labels): string {
  const parsed = ACTIONS[type].config.safeParse(config);
  if (!parsed.success) return ACTION_LABELS[type].toLowerCase();
  const c = parsed.data as Record<string, unknown>;
  const where = (projectId: unknown, useSubject: unknown) =>
    projectId
      ? ` in ${quoted(labels.project(String(projectId)), "a project")}`
      : useSubject
        ? " in the same project"
        : "";
  switch (type) {
    case "create_note": {
      const template = c.templateId
        ? ` from the ${quoted(labels.template(String(c.templateId)), "chosen")} template`
        : "";
      const title = c.title ? ` titled “${String(c.title)}”` : "";
      const link = c.linkToSubject ? ", linked to the task" : "";
      return `create a note${template}${where(c.projectId, c.useSubjectProject)}${title}${link}`;
    }
    case "create_task": {
      const due =
        typeof c.dueInDays === "number"
          ? `, due in ${c.dueInDays} ${c.dueInDays === 1 ? "day" : "days"}`
          : "";
      return `create a task titled “${String(c.title)}”${where(c.projectId, c.useSubjectProject)}${due}`;
    }
    case "add_tag":
      return `add the tag ${quoted(labels.tag(String(c.tagId)), "a tag")}`;
    case "move_to_project":
      return `move it to ${quoted(labels.project(String(c.projectId)), "a project")}`;
    case "set_due":
      return c.mode === "NEXT_MONDAY"
        ? "set its due date to next Monday"
        : `set its due date to ${c.days} ${c.days === 1 ? "day" : "days"} from today`;
    case "notify":
      return "notify me";
  }
}

export type DescribableDefinition = {
  trigger: { type: TriggerType; config: unknown };
  conditions: { type: ConditionType; config: unknown }[];
  actions: { type: ActionType; config: unknown; requireApproval?: boolean }[];
};

/** "When a task is completed, if its project is “OZZI”, create a note from the “Review” template." */
export function describeAutomation(def: DescribableDefinition, labels: Labels): string {
  const when = `When ${describeTrigger(def.trigger.type, def.trigger.config)}`;
  const ifs = def.conditions.map((c) => describeCondition(c.type, c.config, labels));
  const acts = def.actions.map(
    (a) =>
      describeAction(a.type, a.config, labels) + (a.requireApproval ? " (after you approve)" : ""),
  );
  const list = (items: string[]) =>
    items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
  const cond = ifs.length > 0 ? `, if ${list(ifs)}` : "";
  const then = acts.length > 0 ? `, ${list(acts)}.` : ".";
  return `${when}${cond}${then}`;
}

export const NO_LABELS: Labels = {
  project: () => undefined,
  tag: () => undefined,
  template: () => undefined,
};

export type StoredDefinition = {
  trigger: { type: TriggerType; config: Record<string, unknown> };
  conditions: { type: ConditionType; config: Record<string, unknown> }[];
  actions: { type: ActionType; config: Record<string, unknown>; requireApproval: boolean }[];
};

/** Checks a definition and returns it with every config parsed (defaults filled in), or the problems, by path. */
export function normalizeDefinition(
  input: unknown,
): { ok: true; value: StoredDefinition } | { ok: false; issues: Record<string, string> } {
  const parsed = definitionSchema.safeParse(input);
  if (!parsed.success) {
    const issues: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.join(".") || "definition";
      issues[key] ??= issue.message;
    }
    return { ok: false, issues };
  }
  const d = parsed.data;
  return {
    ok: true,
    value: {
      trigger: { type: d.trigger.type, config: triggerConfig(d.trigger.type, d.trigger.config) },
      conditions: d.conditions.map((c) => ({
        type: c.type,
        config: conditionConfig(c.type, c.config),
      })),
      actions: d.actions.map((a) => ({
        type: a.type,
        config: actionConfig(a.type, a.config),
        requireApproval: a.requireApproval,
      })),
    },
  };
}
