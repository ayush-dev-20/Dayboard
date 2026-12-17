import { z } from "zod";
import { contextRefSchema } from "./assistant";
import { dateSchema, idSchema } from "./tasks";

// One schema per agent entry (V3 feature 09 §7).

export const GOAL_MAX = 1000;
export const MAX_SCOPE = 5;

export const startRunSchema = z.strictObject({
  goal: z
    .string()
    .trim()
    .min(1, "Say what you want done.")
    .max(GOAL_MAX, `Use ${GOAL_MAX.toLocaleString("en-US")} characters or fewer.`),
  scope: z.array(contextRefSchema).max(MAX_SCOPE, `Pick up to ${MAX_SCOPE} items.`).optional(),
});
export type StartRunInput = z.infer<typeof startRunSchema>;

export const runIdSchema = z.strictObject({ id: idSchema });

/** The cursor-based read: only the steps after this position. */
export const runQuerySchema = z.object({
  after: z.coerce.number().int().min(-1).max(10_000).default(-1),
});

/** What the person changed on the approval card: which rows stay, and an edited title or date. Nothing else can be edited. */
export const editPlanSchema = z.strictObject({
  planId: idSchema,
  rows: z
    .array(
      z.strictObject({
        id: z.string().regex(/^o\d{1,3}$/),
        include: z.boolean(),
        title: z.string().trim().min(1).max(200).optional(),
        dueDate: dateSchema.nullable().optional(),
      }),
    )
    .min(1)
    .max(50),
});
export type EditPlanInput = z.infer<typeof editPlanSchema>;

export const applyPlanSchema = z.strictObject({ approvalId: idSchema });
