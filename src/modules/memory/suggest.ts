import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { loadNote } from "@/db/queries/ai";
import { generateStructured } from "@/lib/ai";
import { dataBlock, PROMPT_VERSIONS, systemPrompts } from "@/lib/ai/prompts";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { memorySuggestionsOutputSchema, normalizeSuggestions } from "@/lib/memory/schema";
import { createMemory, getMemoryPrefs } from "./service";
import { memoryItems } from "@/db/schema/memory";

// "Suggest memories from this note" (V3 feature 10 §4): an explicit action on a note the person OWNS (a note they only reach
// through sharing is the same NOT_FOUND, so other people's words cannot flow into their memory). It writes SUGGESTED rows only; a
// suggestion is never used until the person presses Keep. One AI action, counted against the usual limits by the route's gate.

export async function suggestFromNote(userId: string, noteId: string) {
  const prefs = await getMemoryPrefs(userId);
  if (!prefs.memoryEnabled || !prefs.suggestionsEnabled) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Turn on memory suggestions in Settings → Memory first.",
    );
  }
  const note = await loadNote(userId, noteId);
  if (!note) throw new AppError("NOT_FOUND");
  if (!note.text.trim()) throw new AppError("VALIDATION_ERROR", "This note is empty.");

  const output = await generateStructured({
    userId,
    feature: "MEMORY_SUGGEST",
    tier: "fast",
    system: systemPrompts.MEMORY_SUGGEST,
    prompt: dataBlock("note", `${note.title || "Untitled"}\n\n${note.text}`),
    schema: memorySuggestionsOutputSchema,
    fixture: { noteText: note.text },
  });
  const suggestions = normalizeSuggestions(output);

  let created = 0;
  for (const s of suggestions) {
    try {
      const out = await createMemory(userId, {
        category: s.category,
        text: s.text,
        origin: "SUGGESTION",
        state: "SUGGESTED",
        confidence: s.confidence,
        quality: { model: env.aiProvider, promptVersion: PROMPT_VERSIONS.MEMORY_SUGGEST },
        sources: [{ type: "NOTE", id: note.id, title: note.title || "Untitled" }],
      });
      if (!out.merged) created += 1;
    } catch (error) {
      // A full memory stops the rest; anything else is the caller's.
      if (error instanceof AppError && error.code === "QUOTA_EXCEEDED") break;
      throw error;
    }
  }
  return { created };
}

/** How many suggestions are waiting, for the tab. */
export async function pendingSuggestions(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(memoryItems)
    .where(and(eq(memoryItems.userId, userId), eq(memoryItems.approvalState, "SUGGESTED")));
  return row?.n ?? 0;
}
