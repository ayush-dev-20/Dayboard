import { dataBlock } from "@/lib/ai/prompts";
import { PROMPT_MEMORY_CHARS, PROMPT_MEMORY_COUNT } from "./types";

// Which memories go into a prompt, and the block they go in (V3 feature 10 §3). Pure, so the rules can be tested without a
// database. The query has already removed everything that must never be used (master off, category off, memory off, suggestions).

export type Candidate = {
  id: string;
  text: string;
  lastUsedAt: Date | null;
  createdAt: Date;
};

const STOP = new Set([
  "the",
  "and",
  "for",
  "are",
  "but",
  "not",
  "you",
  "with",
  "this",
  "that",
  "from",
  "have",
  "has",
  "was",
  "were",
  "what",
  "when",
  "where",
  "who",
  "how",
  "why",
  "can",
  "does",
  "did",
  "will",
  "would",
  "should",
  "could",
  "about",
  "into",
  "than",
  "then",
  "them",
  "they",
  "their",
  "there",
  "your",
  "mine",
  "his",
  "her",
  "its",
  "our",
  "any",
  "all",
]);

export function wordsOf(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 3 && !STOP.has(w)),
  );
}

/** How many distinct words of the question a memory shares. */
export function overlap(question: string, text: string): number {
  const q = wordsOf(question);
  if (q.size === 0) return 0;
  let n = 0;
  for (const w of wordsOf(text)) if (q.has(w)) n += 1;
  return n;
}

const time = (d: Date | null) => (d ? d.getTime() : -1);

/**
 * Up to 20 memories, at most 1,500 characters of text. When there are more than fit, the ones that share words with the
 * question come first, then the most recently used, then the newest.
 */
export function pickForPrompt<T extends Candidate>(
  candidates: readonly T[],
  question: string,
  limits: { count?: number; chars?: number } = {},
): T[] {
  const count = limits.count ?? PROMPT_MEMORY_COUNT;
  const chars = limits.chars ?? PROMPT_MEMORY_CHARS;
  const ranked = candidates
    .map((c) => ({ c, score: overlap(question, c.text) }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        time(b.c.lastUsedAt) - time(a.c.lastUsedAt) ||
        b.c.createdAt.getTime() - a.c.createdAt.getTime() ||
        a.c.id.localeCompare(b.c.id),
    );
  const out: T[] = [];
  let used = 0;
  for (const { c } of ranked) {
    if (out.length >= count) break;
    const cost = c.text.length + 3; // "- " and the newline
    if (used + cost > chars) continue;
    out.push(c);
    used += cost;
  }
  return out;
}

/** The `<data>` block the assistant receives. Empty input gives null: no block at all. */
export function memoryBlock(memories: readonly { text: string }[]): string | null {
  if (memories.length === 0) return null;
  return dataBlock("memory", memories.map((m) => `- ${m.text}`).join("\n"));
}
