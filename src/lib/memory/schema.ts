import { z } from "zod";
import { cleanMemoryText, MAX_SUGGESTIONS, MEMORY_CATEGORIES, MEMORY_MAX_CHARS } from "./types";

// What the model may return when asked to suggest memories from a note (V3 feature 10 §4). Plain text only; the server cleans it
// again, drops what is empty and merges repeats, so nothing the model says reaches a prompt until the person presses Keep.

export const memorySuggestionsOutputSchema = z.object({
  suggestions: z
    .array(
      z.object({
        text: z
          .string()
          .min(1)
          .max(MEMORY_MAX_CHARS * 2),
        category: z.enum(MEMORY_CATEGORIES),
        confidence: z.number().min(0).max(1).default(0.5),
      }),
    )
    .max(MAX_SUGGESTIONS * 2),
});
export type MemorySuggestionsOutput = z.infer<typeof memorySuggestionsOutputSchema>;

/** Clean, drop empties and repeats (same category, same words), and keep at most five. */
export function normalizeSuggestions(output: MemorySuggestionsOutput) {
  const seen = new Set<string>();
  const out: { text: string; category: (typeof MEMORY_CATEGORIES)[number]; confidence: number }[] =
    [];
  for (const s of output.suggestions) {
    const text = cleanMemoryText(s.text);
    if (!text) continue;
    const key = `${s.category}:${text.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text, category: s.category, confidence: s.confidence });
    if (out.length >= MAX_SUGGESTIONS) break;
  }
  return out;
}
