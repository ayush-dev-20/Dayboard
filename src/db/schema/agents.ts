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

// The AI agent runtime (V3 feature 09, docs/decisions/0022 and 0025). A run is one goal; its steps are what it looked at and
// staged; a plan is the list of changes it proposes, held until the person approves the exact list; an effect is the record that
// makes applying idempotent. Steps hold counts and refs only, never titles or text. The goal and the answer are the person's
// own text, kept in their own run record.

export const AGENT_RUN_STATUSES = [
  "PLANNING",
  "RUNNING",
  "WAITING_APPROVAL",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
] as const;
export const AGENT_ORIGINS = ["APP", "MCP"] as const;
export const AGENT_STEP_KINDS = ["TOOL", "STAGE", "APPLY", "NOTE"] as const;
export const AGENT_STEP_STATUSES = ["OK", "FAILED", "SKIPPED"] as const;
export const AGENT_PLAN_STATUSES = [
  "PENDING",
  "APPLYING",
  "APPLIED",
  "REJECTED",
  "CANCELLED",
  "EXPIRED",
  "FAILED",
] as const;

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // The person's own words. Private user data, like a note.
    goal: text("goal").notNull(),
    status: text("status").notNull().default("PLANNING"),
    origin: text("origin").notNull().default("APP"),
    // For an MCP burst: the token and the client's own name ("Claude Code"), for the "From …" label.
    tokenId: uuid("token_id"),
    clientName: text("client_name"),
    errorCode: text("error_code"),
    model: text("model"),
    promptVersion: text("prompt_version"),
    correlationId: uuid("correlation_id").notNull(),
    // Up to five { type, id } the person pointed the run at.
    scope: jsonb("scope").$type<{ type: string; id: string }[]>().notNull().default([]),
    stepCount: integer("step_count").notNull().default(0),
    // The final reply, shown to the person only.
    answer: text("answer"),
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agent_runs_user_created_idx").on(t.userId, t.createdAt.desc()),
    index("agent_runs_token_idx").on(t.tokenId, t.endedAt.desc()),
    check("agent_runs_status", sql`${t.status} in (${list(AGENT_RUN_STATUSES)})`),
    check("agent_runs_origin", sql`${t.origin} in (${list(AGENT_ORIGINS)})`),
    check("agent_runs_goal_length", sql`char_length(${t.goal}) between 1 and 1000`),
    check("agent_runs_answer_length", sql`${t.answer} is null or char_length(${t.answer}) <= 4000`),
  ],
);

export const agentSteps = pgTable(
  "agent_steps",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    idx: integer("idx").notNull(),
    kind: text("kind").notNull(),
    toolName: text("tool_name"),
    status: text("status").notNull().default("OK"),
    // Counts, kinds and item refs from an allow-list. Never a title or text.
    summary: jsonb("summary").$type<Record<string, unknown>>().notNull().default({}),
    errorCode: text("error_code"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.idx] }),
    check("agent_steps_kind", sql`${t.kind} in (${list(AGENT_STEP_KINDS)})`),
    check("agent_steps_status", sql`${t.status} in (${list(AGENT_STEP_STATUSES)})`),
  ],
);

export type AgentOperationJson = {
  id: string;
  tool: string;
  input: Record<string, unknown>;
  hash: string;
};

// The staged changes. Immutable once approval is requested, except that the person's edit creates a new hash.
export const agentPlans = pgTable(
  "agent_plans",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    operations: jsonb("operations").$type<AgentOperationJson[]>().notNull(),
    // The approval's own row; no foreign key, as `approval_requests` is shared and may be pruned on its own.
    approvalId: uuid("approval_id"),
    status: text("status").notNull().default("PENDING"),
    autoApproved: boolean("auto_approved").notNull().default(false),
    // While one worker applies the plan it holds this lease; a crashed worker's lease runs out and another resumes.
    applyLeaseAt: timestamp("apply_lease_at", { withTimezone: true }),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agent_plans_run_idx").on(t.runId),
    uniqueIndex("agent_plans_approval_idx").on(t.approvalId),
    check("agent_plans_status", sql`${t.status} in (${list(AGENT_PLAN_STATUSES)})`),
  ],
);

// Makes applying idempotent: written in the same transaction as the thing an operation creates, under `{approvalId}:{operationId}:{n}`.
export const agentEffects = pgTable(
  "agent_effects",
  {
    key: text("key").primaryKey(),
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("agent_effects_run_idx").on(t.runId)],
);

// Personal access tokens for external AI tools (V3 feature 09 §7A). Only the hash of the secret is kept.
export const mcpTokens = pgTable(
  "mcp_tokens",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    // The first characters of the secret ("dbk_ab12"), so the person can recognise it.
    prefix: text("prefix").notNull(),
    scopes: text("scopes").array().notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("mcp_tokens_hash_idx").on(t.tokenHash),
    index("mcp_tokens_user_idx").on(t.userId, t.createdAt.desc()),
    check("mcp_tokens_name_length", sql`char_length(${t.name}) between 1 and 60`),
  ],
);

export type AgentRun = typeof agentRuns.$inferSelect;
export type AgentStep = typeof agentSteps.$inferSelect;
export type AgentPlan = typeof agentPlans.$inferSelect;
export type McpToken = typeof mcpTokens.$inferSelect;
