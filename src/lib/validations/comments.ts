import { z } from "zod";
import { COMMENT_MAX, QUOTE_MAX } from "@/lib/comments/rules";
import { idSchema } from "./tasks";

export const commentTargetSchema = z.enum(["NOTE", "TASK"]);
const bodySchema = z
  .string()
  .trim()
  .min(1, "Write a comment first.")
  .max(COMMENT_MAX, `Comments can be up to ${COMMENT_MAX} characters.`);

// A block id as the editor assigns it (feature 06 §2).
export const blockIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,36}$/, "That block isn't valid.");

export const createThreadSchema = z.strictObject({
  targetType: commentTargetSchema,
  targetId: idSchema,
  anchorBlockId: blockIdSchema.nullish(),
  anchorQuote: z
    .string()
    .max(QUOTE_MAX * 4)
    .nullish(),
  body: bodySchema,
});
export const replyToThreadSchema = z.strictObject({ threadId: idSchema, body: bodySchema });
export const editCommentSchema = z.strictObject({ id: idSchema, body: bodySchema });
export const commentIdSchema = z.strictObject({ id: idSchema });
export const threadIdSchema = z.strictObject({ id: idSchema });
export const listThreadsSchema = z.strictObject({
  targetType: commentTargetSchema,
  targetId: idSchema,
});
export const createTaskFromThreadSchema = z.strictObject({
  threadId: idSchema,
  title: z.string().trim().min(1).max(500).optional(),
});
export const listMentionableSchema = z.strictObject({
  targetType: commentTargetSchema,
  targetId: idSchema,
  query: z.string().max(100).default(""),
});

export const markReadSchema = z.union([
  z.strictObject({ all: z.literal(true) }),
  z.strictObject({ ids: z.array(idSchema).min(1).max(100) }),
]);
