import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
// Relative imports: drizzle-kit loads this file without the `@/` alias.
import { uuidv7 } from "../../lib/ids";
import { user } from "./auth";

// The automation engine (V3 feature 08, docs/decisions/0021). A definition is validated JSON; a run is one pass of it, with its
// steps; an effect is the record that makes a step idempotent; an approval is a person's yes or no to one step. Nothing here
// stores a title or text: run results and summaries hold ids, counts and kinds.

export const RUN_STATUSES = [
  "QUEUED",
  "RUNNING",
  "WAITING_APPROVAL",
  "SUCCEEDED",
  "FAILED",
  "SKIPPED",
  "CANCELLED",
] as const;
export const STEP_STATUSES = ["PENDING", "OK", "SKIPPED", "FAILED", "WAITING_APPROVAL"] as const;
export const STEP_KINDS = ["CONDITION", "ACTION"] as const;
export const DISABLED_REASONS = ["USER", "RATE_CAP", "REPEATED_FAILURE", "INVALID"] as const;
export const APPROVAL_STATUSES = ["PENDING", "APPROVED", "REJECTED", "EXPIRED"] as const;
export const APPROVAL_REQUESTERS = ["AUTOMATION", "AGENT"] as const;
export const RISK_CLASSES = ["READ_ONLY", "LOCAL_REVERSIBLE", "LOCAL_DESTRUCTIVE"] as const;

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export type AutomationTriggerJson = { type: string; config: Record<string, unknown> };
export type AutomationConditionJson = { type: string; config: Record<string, unknown> };
export type AutomationActionJson = {
  type: string;
  config: Record<string, unknown>;
  requireApproval: boolean;
};
export type AutomationDefinition = {
  trigger: AutomationTriggerJson;
  conditions: AutomationConditionJson[];
  actions: AutomationActionJson[];
};

export const automations = pgTable(
  "automations",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    // Bumped by every edit. A run keeps the version it started with.
    version: integer("version").notNull().default(1),
    // The version whose preview the person has seen. Turning on needs previewed_version = version.
    previewedVersion: integer("previewed_version"),
    trigger: jsonb("trigger").$type<AutomationTriggerJson>().notNull(),
    conditions: jsonb("conditions").$type<AutomationConditionJson[]>().notNull().default([]),
    actions: jsonb("actions").$type<AutomationActionJson[]>().notNull().default([]),
    disabledReason: text("disabled_reason"),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    // Schedule automations only: the next local window to fire. Read by the one-minute scan.
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    index("automations_user_idx").on(t.userId, t.deletedAt),
    index("automations_schedule_idx")
      .on(t.nextRunAt)
      .where(sql`${t.enabled} and ${t.nextRunAt} is not null and ${t.deletedAt} is null`),
    check("automations_name_length", sql`char_length(${t.name}) between 1 and 120`),
    check(
      "automations_disabled_reason",
      sql`${t.disabledReason} is null or ${t.disabledReason} in (${list(DISABLED_REASONS)})`,
    ),
  ],
);

export const automationRuns = pgTable(
  "automation_runs",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    automationVersion: integer("automation_version").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // The event that fired it. Null for manual and schedule runs. No foreign key: events are pruned.
    eventId: uuid("event_id"),
    correlationId: uuid("correlation_id").notNull(),
    // What the run acts on, when it has a subject item.
    subjectType: text("subject_type"),
    subjectId: uuid("subject_id"),
    // The trigger, conditions and actions as they were when the run was made: a retry or a resume after approval uses these.
    definition: jsonb("definition").$type<AutomationDefinition>().notNull(),
    status: text("status").notNull().default("QUEUED"),
    skipReason: text("skip_reason"),
    errorCode: text("error_code"),
    retryCount: integer("retry_count").notNull().default(0),
    // The depth of the event that caused it (0 for a manual or schedule run); its own writes are depth + 1.
    depth: integer("depth").notNull().default(0),
    causationId: uuid("causation_id"),
    scheduleWindow: text("schedule_window"),
    // Counts and kinds only ("Created 1 note").
    summary: text("summary"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("automation_runs_event_idx")
      .on(t.automationId, t.eventId)
      .where(sql`${t.eventId} is not null`),
    uniqueIndex("automation_runs_window_idx")
      .on(t.automationId, t.scheduleWindow)
      .where(sql`${t.scheduleWindow} is not null`),
    index("automation_runs_user_created_idx").on(t.userId, t.createdAt.desc()),
    index("automation_runs_automation_idx").on(t.automationId, t.createdAt.desc()),
    check("automation_runs_status", sql`${t.status} in (${list(RUN_STATUSES)})`),
    check(
      "automation_runs_summary_length",
      sql`${t.summary} is null or char_length(${t.summary}) <= 200`,
    ),
  ],
);

export const automationRunSteps = pgTable(
  "automation_run_steps",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => automationRuns.id, { onDelete: "cascade" }),
    idx: integer("idx").notNull(),
    kind: text("kind").notNull(),
    type: text("type").notNull(),
    status: text("status").notNull().default("PENDING"),
    // Ids and counts only.
    result: jsonb("result").$type<Record<string, unknown>>(),
    errorCode: text("error_code"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.idx] }),
    check("automation_run_steps_kind", sql`${t.kind} in (${list(STEP_KINDS)})`),
    check("automation_run_steps_status", sql`${t.status} in (${list(STEP_STATUSES)})`),
  ],
);

// The idempotency record: written in the same transaction as the thing an action creates, under a key that names the run,
// the step and the item. A retry finds the key and creates nothing.
export const automationEffects = pgTable(
  "automation_effects",
  {
    key: text("key").primaryKey(),
    runId: uuid("run_id")
      .notNull()
      .references(() => automationRuns.id, { onDelete: "cascade" }),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("automation_effects_run_idx").on(t.runId)],
);

// A person's yes or no to one step (shared with the agent runtime, feature 09). `input_hash` binds the answer to the exact
// validated input, so a changed input needs a new request.
export const approvalRequests = pgTable(
  "approval_requests",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    requesterType: text("requester_type").notNull(),
    // The run id. No foreign key: feature 09 puts its own ids here.
    requesterId: uuid("requester_id").notNull(),
    stepRef: text("step_ref").notNull(),
    riskClass: text("risk_class").notNull(),
    summary: text("summary").notNull(),
    items: jsonb("items")
      .$type<{ type: string; id?: string; label: string }[]>()
      .notNull()
      .default([]),
    inputHash: text("input_hash").notNull(),
    status: text("status").notNull().default("PENDING"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true })
      .notNull()
      .default(sql`now() + interval '7 days'`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("approval_requests_user_status_idx").on(t.userId, t.status, t.createdAt.desc()),
    uniqueIndex("approval_requests_step_idx").on(
      t.requesterType,
      t.requesterId,
      t.stepRef,
      t.inputHash,
    ),
    check("approval_requests_requester", sql`${t.requesterType} in (${list(APPROVAL_REQUESTERS)})`),
    check("approval_requests_risk", sql`${t.riskClass} in (${list(RISK_CLASSES)})`),
    check("approval_requests_status", sql`${t.status} in (${list(APPROVAL_STATUSES)})`),
    check("approval_requests_summary_length", sql`char_length(${t.summary}) between 1 and 200`),
  ],
);

export type Automation = typeof automations.$inferSelect;
export type AutomationRun = typeof automationRuns.$inferSelect;
export type AutomationRunStep = typeof automationRunSteps.$inferSelect;
export type ApprovalRequest = typeof approvalRequests.$inferSelect;
