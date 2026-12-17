import { z } from "zod";
import { MEMORY_CATEGORIES, MEMORY_MAX_CHARS } from "@/lib/memory/types";

const category = z.enum(MEMORY_CATEGORIES);
const memoryText = z
  .string()
  .trim()
  .min(1, "Write what to remember.")
  .max(MEMORY_MAX_CHARS * 2);

export const addMemorySchema = z.strictObject({ category, text: memoryText });
export const rememberFromChatSchema = addMemorySchema;
export const updateMemorySchema = z.strictObject({
  id: z.uuid(),
  text: memoryText.optional(),
  category: category.optional(),
  enabled: z.boolean().optional(),
});
export const memoryIdSchema = z.strictObject({ id: z.uuid() });
export const setMemoryPreferencesSchema = z.strictObject({
  memoryEnabled: z.boolean().optional(),
  suggestionsEnabled: z.boolean().optional(),
  categories: z.partialRecord(category, z.boolean()).optional(),
});
export const suggestMemoriesRequestSchema = z.strictObject({ noteId: z.uuid() });
export const listMemoriesSchema = z.strictObject({
  category: category.optional(),
  state: z.enum(["SUGGESTED", "APPROVED"]).optional(),
});
