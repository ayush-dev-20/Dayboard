import { z } from "zod";
import { NAME_MAX } from "@/modules/automations/definitions";
import { idSchema } from "./tasks";

// Inputs of the automation actions (V3 feature 08 §6). Strict. The definition itself is checked by the registry
// (`normalizeDefinition`), which knows every trigger, condition and action; here it is only the shape.

const squash = (v: string) => v.replace(/\s+/g, " ").trim();

export const automationNameSchema = z
  .string()
  .transform(squash)
  .pipe(
    z
      .string()
      .min(1, "Give the automation a name.")
      .max(NAME_MAX, `Use ${NAME_MAX} characters or fewer.`),
  );

const part = z.strictObject({ type: z.string().max(40), config: z.unknown() });

export const definitionInputSchema = z.strictObject({
  trigger: part,
  conditions: z.array(part).max(10),
  actions: z.array(part.extend({ requireApproval: z.boolean().optional() })).max(10),
});

export const automationIdSchema = z.strictObject({ id: idSchema });
export const createAutomationSchema = z.strictObject({
  name: automationNameSchema,
  definition: definitionInputSchema,
});
export const updateAutomationSchema = z.strictObject({
  id: idSchema,
  name: automationNameSchema.optional(),
  definition: definitionInputSchema.optional(),
});
export const setEnabledSchema = z.strictObject({ id: idSchema, enabled: z.boolean() });
export const subjectSchema = z.strictObject({ type: z.enum(["task", "note"]), id: idSchema });
export const previewSchema = z.strictObject({
  id: idSchema.optional(),
  draft: definitionInputSchema.optional(),
});
export const testSchema = previewSchema.extend({ subject: subjectSchema.optional() });
export const runNowSchema = z.strictObject({ id: idSchema, subject: subjectSchema.optional() });
export const runIdSchema = z.strictObject({ runId: idSchema });
export const decideApprovalSchema = z.strictObject({
  id: idSchema,
  decision: z.enum(["APPROVED", "REJECTED"]),
});
export const listRunsSchema = z.strictObject({
  automationId: idSchema.optional(),
  status: z
    .enum(["QUEUED", "RUNNING", "WAITING_APPROVAL", "SUCCEEDED", "FAILED", "SKIPPED", "CANCELLED"])
    .optional(),
  before: z.iso.datetime().optional(),
});
export const listApprovalsSchema = z.strictObject({
  status: z.enum(["PENDING", "APPROVED", "REJECTED", "EXPIRED"]).default("PENDING"),
});

/** The command menu's pickers (V3 feature 11): which automations to list. */
export const automationPicksSchema = z.strictObject({ for: z.enum(["run", "enable", "disable"]) });
