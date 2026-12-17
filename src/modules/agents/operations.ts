import { createHash } from "node:crypto";
import { z } from "zod";
import { COMMENT_TARGETS } from "@/db/schema/comments";
import type { AgentOperationJson } from "@/db/schema/agents";
import { createRowSchema, linkRowSchema, updateRowSchema } from "@/lib/validations/assistant";
import { idSchema } from "@/lib/validations/tasks";

// What an agent can ask to have done (V3 feature 09 §2 and §3.3). A stage tool turns the model's request into one or more
// **operations**: one item each, so a person can untick a row and a hash covers exactly what will run. An operation is
// validated here when it is staged, when the person edits it, and again when it is applied. Pure: no database, no model.

/** A plan that touches this many items is treated as destructive for approval, whatever its tools say (spec §2 "Bulk rule"). */
export const BULK_THRESHOLD = 10;
export const MAX_PLAN_OPERATIONS = 50;

export const OPERATION_TOOLS = [
  "createNote",
  "createTask",
  "updateTask",
  "linkNoteToTask",
  "archiveItem",
  "createComment",
] as const;
export type OperationTool = (typeof OPERATION_TOOLS)[number];

const noteText = z.string().trim().max(8000);
const noteTitle = z.string().trim().min(1).max(200);

export const operationSchemas = {
  createNote: z.strictObject({
    title: noteTitle,
    text: noteText.optional(),
    projectId: idSchema.nullish(),
    linkTaskId: idSchema.nullish(),
  }),
  createTask: createRowSchema,
  updateTask: updateRowSchema,
  linkNoteToTask: linkRowSchema,
  archiveItem: z.strictObject({ type: z.enum(["task", "note"]), id: idSchema }),
  createComment: z.strictObject({
    targetType: z.enum(COMMENT_TARGETS),
    targetId: idSchema,
    body: z.string().trim().min(1).max(2000),
  }),
} as const satisfies Record<OperationTool, z.ZodType>;

export type OperationInput = {
  [K in OperationTool]: z.infer<(typeof operationSchemas)[K]>;
};

export type StagedOperation = AgentOperationJson;

export function isOperationTool(value: string): value is OperationTool {
  return (OPERATION_TOOLS as readonly string[]).includes(value);
}

/** The input as validated, or null: unknown keys are refused, never ignored. */
export function parseOperationInput(tool: string, input: unknown): Record<string, unknown> | null {
  if (!isOperationTool(tool)) return null;
  const parsed = operationSchemas[tool].safeParse(input);
  return parsed.success ? (parsed.data as Record<string, unknown>) : null;
}

const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>)
            .filter(([, x]) => x !== undefined && x !== null)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, x]) => [k, canonical(x)]),
        )
      : v;

const sha = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");

/** A fingerprint of what one operation would do. Same input, same hash; any change, a different one. */
export function hashOperation(tool: string, input: unknown): string {
  return sha({ tool, input });
}

/** The fingerprint an approval is bound to: every operation, in order, with its own hash. */
export function hashPlan(operations: { id: string; hash: string }[]): string {
  return sha(operations.map((o) => ({ id: o.id, hash: o.hash })));
}

export function makeOperation(id: string, tool: OperationTool, input: unknown): StagedOperation {
  const valid = parseOperationInput(tool, input);
  if (!valid) throw new Error(`Invalid ${tool} operation.`);
  return { id, tool, input: valid, hash: hashOperation(tool, valid) };
}

/** True when the stored hashes still match what each operation says (a plan changed behind our back fails here). */
export function operationsIntact(operations: StagedOperation[]): boolean {
  return operations.every(
    (o) =>
      isOperationTool(o.tool) &&
      parseOperationInput(o.tool, o.input) !== null &&
      hashOperation(o.tool, o.input) === o.hash,
  );
}

export type PlanRisk = "LOCAL_REVERSIBLE" | "LOCAL_DESTRUCTIVE";

/** Every operation is reversible on its own (nothing is deleted); many at once are not, so they need the explicit button. */
export function planRisk(operationCount: number): PlanRisk {
  return operationCount >= BULK_THRESHOLD ? "LOCAL_DESTRUCTIVE" : "LOCAL_REVERSIBLE";
}

/** The items an operation touches, for the approval card ("Create 1 note, 3 tasks"). */
export function countByTool(operations: { tool: string }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const o of operations) out[o.tool] = (out[o.tool] ?? 0) + 1;
  return out;
}

const PHRASES: Record<OperationTool, [string, string]> = {
  createNote: ["note", "notes"],
  createTask: ["task", "tasks"],
  updateTask: ["task change", "task changes"],
  linkNoteToTask: ["note link", "note links"],
  archiveItem: ["archive", "archives"],
  createComment: ["comment", "comments"],
};

/** "Create 1 note and 3 tasks" style summary built from counts only (an approval's summary is at most 200 characters). */
export function summaryOf(operations: { tool: string }[], past = false): string {
  const counts = countByTool(operations);
  const verbs: Record<OperationTool, string> = past
    ? {
        createNote: "Created",
        createTask: "Created",
        updateTask: "Updated",
        linkNoteToTask: "Linked",
        archiveItem: "Archived",
        createComment: "Added",
      }
    : {
        createNote: "Create",
        createTask: "Create",
        updateTask: "Update",
        linkNoteToTask: "Link",
        archiveItem: "Archive",
        createComment: "Add",
      };
  const parts: string[] = [];
  for (const tool of OPERATION_TOOLS) {
    const n = counts[tool];
    if (!n) continue;
    const [one, many] = PHRASES[tool];
    parts.push(`${verbs[tool]} ${n} ${n === 1 ? one : many}`);
  }
  return parts.join(", ").slice(0, 200) || "Make changes";
}
