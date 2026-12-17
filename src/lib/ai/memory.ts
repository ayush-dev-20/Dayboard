import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { memoryItems, memoryPreferences } from "@/db/schema/memory";
import { memoryBlock, pickForPrompt } from "@/lib/memory/rank";
import { MEMORY_CATEGORIES } from "@/lib/memory/types";
import { recordMemoryUse } from "@/modules/memory/service";

// Which memories a prompt may carry (V3 feature 10 §3). Everything that must never be used is excluded in the query itself:
// memory off, the category off, the single memory off, and anything still only suggested. The ranking and the block are pure
// (`@/lib/memory/rank`); this file adds the database and the use counters.

export type UsedMemory = { id: string; text: string; category: string };

/** The memories that may be used right now for this question, best first, within the prompt limits. */
export async function selectMemories(userId: string, question: string): Promise<UsedMemory[]> {
  const [prefs] = await db
    .select()
    .from(memoryPreferences)
    .where(eq(memoryPreferences.userId, userId))
    .limit(1);
  if (!prefs?.memoryEnabled) return [];
  const off = new Set(
    Object.entries(prefs.categoriesEnabled ?? {})
      .filter(([, on]) => on === false)
      .map(([c]) => c),
  );
  const categories = MEMORY_CATEGORIES.filter((c) => !off.has(c));
  if (categories.length === 0) return [];
  const rows = await db
    .select({
      id: memoryItems.id,
      text: memoryItems.text,
      category: memoryItems.category,
      lastUsedAt: memoryItems.lastUsedAt,
      createdAt: memoryItems.createdAt,
    })
    .from(memoryItems)
    .where(
      and(
        eq(memoryItems.userId, userId),
        eq(memoryItems.approvalState, "APPROVED"),
        eq(memoryItems.enabled, true),
        inArray(memoryItems.category, categories),
      ),
    );
  return pickForPrompt(rows, question).map((r) => ({
    id: r.id,
    text: r.text,
    category: r.category,
  }));
}

/**
 * For the assistant: the `<data name="memory">` block and the ids it carries. Use counters change only here, when the block
 * is really going into a prompt.
 */
export async function memoryForAssistant(
  userId: string,
  question: string,
): Promise<{ block: string | null; ids: string[] }> {
  const picked = await selectMemories(userId, question);
  const block = memoryBlock(picked);
  if (!block) return { block: null, ids: [] };
  const ids = picked.map((m) => m.id);
  await recordMemoryUse(userId, ids);
  return { block, ids };
}
