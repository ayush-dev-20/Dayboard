import type { z } from "zod";
import type { DayPrefs } from "@/lib/dates/today";
import type { SourceRegistry } from "@/lib/ai/assistant/registry";
import type { Scope } from "@/lib/ai/assistant/scope";
import type { StepSummary } from "../labels";

// What every agent tool declares (V3 feature 09 §2). The registry test fails if a field is missing, if a read-only tool imports
// a mutation, or if an approval policy is weaker than the risk allows.

export const TOOL_SCOPES = [
  "tasks:read",
  "notes:read",
  "journal:read",
  "calendar:read",
  "memories:read",
  "tasks:stage",
  "notes:stage",
  "comments:stage",
] as const;
export type ToolScope = (typeof TOOL_SCOPES)[number];

export const RISKS = ["READ_ONLY", "LOCAL_REVERSIBLE", "LOCAL_DESTRUCTIVE"] as const;
export type Risk = (typeof RISKS)[number];
export type ApprovalPolicy = "NEVER" | "USER_SETTING" | "ALWAYS";

/** The weakest approval policy a risk allows. A tool may be stricter, never weaker. */
export const ALLOWED_APPROVAL: Record<Risk, readonly ApprovalPolicy[]> = {
  READ_ONLY: ["NEVER"],
  LOCAL_REVERSIBLE: ["USER_SETTING", "ALWAYS"],
  LOCAL_DESTRUCTIVE: ["ALWAYS"],
};

export type Origin = "APP" | "MCP";

export type ToolContext = {
  userId: string;
  origin: Origin;
  prefs: DayPrefs;
  /** The person's current day, "YYYY-MM-DD". */
  today: string;
  /** The items the person pointed the run at; every tool stays inside them. Null: the whole workspace (the owner's own). */
  scope: Scope | null;
  /** The labelled items this run has seen. */
  registry: SourceRegistry;
  /** Scopes the caller holds. Null: all of them (a signed-in person). A token holds a subset. */
  scopes: ReadonlySet<ToolScope> | null;
  /** Whether calendar event titles may be shown (the same switch planning uses). */
  seesEventTitles: boolean;
};

export type ToolOutcome = {
  /** What the model reads. Retrieved text is inside `<data>` blocks. */
  text: string;
  /** The labelled items behind `text`, for a caller that wants them as data (the mock script, tests). */
  items?: { label: string; type: string; id: string; title: string; body: string }[];
  /** Read tools: how many things were returned, by kind, for the step. */
  found?: {
    count: number;
    kinds: Record<string, number>;
    refs?: { type: string; id: string; label?: string }[];
  };
  /** Stage tools: the operations to add to the plan (validated, not yet hashed). */
  operations?: { tool: string; input: unknown }[];
  extra?: StepSummary;
};

export type AgentTool<I = unknown> = {
  name: string;
  description: string;
  inputSchema: z.ZodType<I>;
  scope: ToolScope;
  /** Other scopes that also let a caller use the tool (a search reads notes or tasks). */
  anyOf?: readonly ToolScope[];
  risk: Risk;
  approval: ApprovalPolicy;
  /** The audit action recorded when what it staged is applied, for example "agent.note.created". */
  auditEvent: string;
  /** "read" returns data; "stage" validates and returns operations. Neither writes. */
  kind: "read" | "stage";
  /** The operation kinds a stage tool produces (they decide what applying does). */
  produces?: readonly string[];
  /** Counts and refs for the timeline. Never text. */
  summarize(input: I, outcome: ToolOutcome): StepSummary;
  execute(ctx: ToolContext, input: I): Promise<ToolOutcome>;
};

export function has(ctx: ToolContext, scope: ToolScope): boolean {
  return ctx.scopes === null || ctx.scopes.has(scope);
}
