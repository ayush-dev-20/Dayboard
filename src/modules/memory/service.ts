import "server-only";
import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { notes, projects, tasks } from "@/db/schema";
import { memoryItems, memoryPreferences, memorySources } from "@/db/schema/memory";
import { AppError } from "@/lib/errors";
import { uuidv7 } from "@/lib/ids";
import { getPreferences } from "@/lib/preferences";
import {
  cleanMemoryText,
  MEMORY_CATEGORIES,
  MEMORY_LIMIT,
  MEMORY_MAX_SOURCES,
  SOURCE_TITLE_MAX,
  type MemoryCategory,
  type MemoryOrigin,
  type MemorySourceType,
  type MemoryState,
} from "@/lib/memory/types";

// Memory (V3 feature 10, docs/decisions/0030). Everything here is scoped to the signed-in person by the caller passing their id;
// another person's memory is the same NOT_FOUND as a missing one. Memory text is never logged.

export type MemoryPrefs = {
  memoryEnabled: boolean;
  categoriesEnabled: Record<MemoryCategory, boolean>;
  suggestionsEnabled: boolean;
};

export type SourceView = {
  type: MemorySourceType;
  id: string | null;
  title: string | null;
  /** False when the note, task or project is gone, trashed or no longer the person's. */
  available: boolean;
};

export type MemoryView = {
  id: string;
  category: MemoryCategory;
  text: string;
  state: MemoryState;
  origin: MemoryOrigin;
  confidence: number | null;
  enabled: boolean;
  useCount: number;
  lastUsedAt: string | null;
  createdAt: string;
  sources: SourceView[];
};

type SourceInput = { type: MemorySourceType; id?: string | null; title?: string | null };

const notFound = () => new AppError("NOT_FOUND");

function isUnique(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

// ---------- preferences ----------

export async function getMemoryPrefs(userId: string): Promise<MemoryPrefs> {
  const [row] = await db
    .select()
    .from(memoryPreferences)
    .where(eq(memoryPreferences.userId, userId))
    .limit(1);
  const map = (row?.categoriesEnabled ?? {}) as Record<string, boolean>;
  const categoriesEnabled = Object.fromEntries(
    MEMORY_CATEGORIES.map((c) => [c, map[c] !== false]),
  ) as Record<MemoryCategory, boolean>;
  return {
    memoryEnabled: row?.memoryEnabled ?? false,
    categoriesEnabled,
    suggestionsEnabled: row?.suggestionsEnabled ?? false,
  };
}

export async function setMemoryPrefs(
  userId: string,
  patch: {
    memoryEnabled?: boolean;
    suggestionsEnabled?: boolean;
    categories?: Partial<Record<MemoryCategory, boolean>>;
  },
): Promise<MemoryPrefs> {
  const current = await getMemoryPrefs(userId);
  const next = {
    memoryEnabled: patch.memoryEnabled ?? current.memoryEnabled,
    suggestionsEnabled: patch.suggestionsEnabled ?? current.suggestionsEnabled,
    categoriesEnabled: { ...current.categoriesEnabled, ...(patch.categories ?? {}) },
  };
  await db
    .insert(memoryPreferences)
    .values({ userId, ...next })
    .onConflictDoUpdate({
      target: memoryPreferences.userId,
      set: { ...next, updatedAt: new Date() },
    });
  return next;
}

// ---------- reading ----------

async function sourcesFor(userId: string, memoryIds: string[]): Promise<Map<string, SourceView[]>> {
  const out = new Map<string, SourceView[]>();
  if (memoryIds.length === 0) return out;
  const rows = await db
    .select()
    .from(memorySources)
    .where(inArray(memorySources.memoryId, memoryIds))
    .orderBy(memorySources.createdAt);
  const noteIds = rows.filter((r) => r.sourceType === "NOTE" && r.sourceId).map((r) => r.sourceId!);
  const taskIds = rows.filter((r) => r.sourceType === "TASK" && r.sourceId).map((r) => r.sourceId!);
  const projectIds = rows
    .filter((r) => r.sourceType === "PROJECT" && r.sourceId)
    .map((r) => r.sourceId!);
  const [liveNotes, liveTasks, liveProjects] = await Promise.all([
    noteIds.length
      ? db
          .select({ id: notes.id })
          .from(notes)
          .where(
            and(
              inArray(notes.id, noteIds),
              eq(notes.userId, userId),
              sql`${notes.deletedAt} is null`,
            ),
          )
      : [],
    taskIds.length
      ? db
          .select({ id: tasks.id })
          .from(tasks)
          .where(
            and(
              inArray(tasks.id, taskIds),
              eq(tasks.userId, userId),
              sql`${tasks.deletedAt} is null`,
            ),
          )
      : [],
    projectIds.length
      ? db
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              inArray(projects.id, projectIds),
              eq(projects.userId, userId),
              sql`${projects.deletedAt} is null`,
            ),
          )
      : [],
  ]);
  const live = {
    NOTE: new Set(liveNotes.map((r) => r.id)),
    TASK: new Set(liveTasks.map((r) => r.id)),
    PROJECT: new Set(liveProjects.map((r) => r.id)),
  };
  for (const r of rows) {
    const type = r.sourceType as MemorySourceType;
    const available =
      type === "CHAT" || type === "MANUAL"
        ? true
        : r.sourceId !== null && live[type as "NOTE" | "TASK" | "PROJECT"].has(r.sourceId);
    const list = out.get(r.memoryId) ?? [];
    list.push({ type, id: r.sourceId, title: r.sourceTitle, available });
    out.set(r.memoryId, list);
  }
  return out;
}

export async function listMemories(
  userId: string,
  filter: { category?: MemoryCategory; state?: MemoryState; ids?: string[] } = {},
): Promise<MemoryView[]> {
  const where = [eq(memoryItems.userId, userId)];
  if (filter.category) where.push(eq(memoryItems.category, filter.category));
  if (filter.state) where.push(eq(memoryItems.approvalState, filter.state));
  if (filter.ids?.length) where.push(inArray(memoryItems.id, filter.ids));
  const rows = await db
    .select()
    .from(memoryItems)
    .where(and(...where))
    .orderBy(desc(memoryItems.createdAt), memoryItems.id);
  const sources = await sourcesFor(
    userId,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({
    id: r.id,
    category: r.category as MemoryCategory,
    text: r.text,
    state: r.approvalState as MemoryState,
    origin: r.origin as MemoryOrigin,
    confidence: r.confidence,
    enabled: r.enabled,
    useCount: r.useCount,
    lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    sources: sources.get(r.id) ?? [],
  }));
}

export async function getMemory(userId: string, id: string): Promise<MemoryView> {
  const [one] = await listMemories(userId, { ids: [id] });
  if (!one) throw notFound();
  return one;
}

/** Counts by category (approved) and how many suggestions are waiting. */
export async function memoryUsage(userId: string) {
  const rows = await db
    .select({
      category: memoryItems.category,
      state: memoryItems.approvalState,
      n: count(),
    })
    .from(memoryItems)
    .where(eq(memoryItems.userId, userId))
    .groupBy(memoryItems.category, memoryItems.approvalState);
  const byCategory: Record<string, number> = {};
  let suggestions = 0;
  let total = 0;
  for (const r of rows) {
    total += r.n;
    if (r.state === "SUGGESTED") suggestions += r.n;
    else byCategory[r.category] = (byCategory[r.category] ?? 0) + r.n;
  }
  return { byCategory, suggestions, total, limit: MEMORY_LIMIT };
}

/** Everything the person keeps, as plain JSON: the hook the account export (feature 12) calls. */
export async function exportMemories(userId: string) {
  const items = await listMemories(userId);
  return items.map((m) => ({
    category: m.category,
    text: m.text,
    state: m.state,
    origin: m.origin,
    enabled: m.enabled,
    useCount: m.useCount,
    lastUsedAt: m.lastUsedAt,
    createdAt: m.createdAt,
    sources: m.sources.map((s) => ({ type: s.type, title: s.title })),
  }));
}

// ---------- writing ----------

async function assertRoom(userId: string) {
  const [row] = await db
    .select({ n: count() })
    .from(memoryItems)
    .where(eq(memoryItems.userId, userId));
  if ((row?.n ?? 0) >= MEMORY_LIMIT) {
    throw new AppError(
      "QUOTA_EXCEEDED",
      `You can keep up to ${MEMORY_LIMIT} memories. Forget one first.`,
    );
  }
}

function cleanSources(sources: SourceInput[]) {
  return sources.slice(0, MEMORY_MAX_SOURCES).map((s) => ({
    sourceType: s.type,
    sourceId: s.id ?? null,
    sourceTitle: s.title
      ? s.title.replace(/\s+/g, " ").trim().slice(0, SOURCE_TITLE_MAX) || null
      : null,
  }));
}

/**
 * Keeps a memory. The same words in the same category are one memory: the existing one is returned (`merged: true`) and nothing is
 * added. Not allowed beyond 100 memories.
 */
export async function createMemory(
  userId: string,
  input: {
    category: MemoryCategory;
    text: string;
    origin: MemoryOrigin;
    state?: MemoryState;
    confidence?: number | null;
    quality?: { model?: string; promptVersion?: string } | null;
    sources?: SourceInput[];
  },
): Promise<{ id: string; merged: boolean }> {
  const text = cleanMemoryText(input.text);
  if (!text) throw new AppError("VALIDATION_ERROR", "Write what to remember.");
  const [existing] = await db
    .select({ id: memoryItems.id })
    .from(memoryItems)
    .where(
      and(
        eq(memoryItems.userId, userId),
        eq(memoryItems.category, input.category),
        sql`lower(${memoryItems.text}) = ${text.toLowerCase()}`,
      ),
    )
    .limit(1);
  if (existing) return { id: existing.id, merged: true };
  await assertRoom(userId);
  const id = uuidv7();
  try {
    await db.transaction(async (tx) => {
      await tx.insert(memoryItems).values({
        id,
        userId,
        category: input.category,
        text,
        approvalState: input.state ?? "APPROVED",
        origin: input.origin,
        confidence: input.confidence ?? null,
        quality: input.quality ?? null,
      });
      const sources = cleanSources(
        input.sources ?? [{ type: input.origin === "CHAT" ? "CHAT" : "MANUAL" }],
      );
      if (sources.length)
        await tx.insert(memorySources).values(sources.map((s) => ({ ...s, memoryId: id })));
    });
  } catch (error) {
    if (isUnique(error)) {
      const [again] = await db
        .select({ id: memoryItems.id })
        .from(memoryItems)
        .where(
          and(
            eq(memoryItems.userId, userId),
            eq(memoryItems.category, input.category),
            sql`lower(${memoryItems.text}) = ${text.toLowerCase()}`,
          ),
        )
        .limit(1);
      if (again) return { id: again.id, merged: true };
    }
    throw error;
  }
  return { id, merged: false };
}

export async function addMemory(userId: string, input: { category: MemoryCategory; text: string }) {
  return createMemory(userId, { ...input, origin: "MANUAL" });
}

/** "Remember this" on a chat message: needs memory on and AI on, and the person's click. */
export async function rememberFromChat(
  userId: string,
  input: { category: MemoryCategory; text: string },
) {
  const [prefs, general] = await Promise.all([getMemoryPrefs(userId), getPreferences(userId)]);
  if (!general.aiEnabled) throw new AppError("AI_DISABLED");
  if (!prefs.memoryEnabled) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Turn on “Remember things for me” in Settings → Memory first.",
    );
  }
  return createMemory(userId, { ...input, origin: "CHAT", sources: [{ type: "CHAT" }] });
}

export async function updateMemory(
  userId: string,
  id: string,
  patch: { text?: string; category?: MemoryCategory; enabled?: boolean },
): Promise<void> {
  const set: Partial<typeof memoryItems.$inferInsert> = { updatedAt: new Date() };
  if (patch.text !== undefined) {
    const text = cleanMemoryText(patch.text);
    if (!text) throw new AppError("VALIDATION_ERROR", "Write what to remember.");
    set.text = text;
  }
  if (patch.category !== undefined) set.category = patch.category;
  if (patch.enabled !== undefined) set.enabled = patch.enabled;
  try {
    const rows = await db
      .update(memoryItems)
      .set(set)
      .where(and(eq(memoryItems.id, id), eq(memoryItems.userId, userId)))
      .returning({ id: memoryItems.id });
    if (rows.length === 0) throw notFound();
  } catch (error) {
    if (isUnique(error)) throw new AppError("CONFLICT", "You already keep that.");
    throw error;
  }
}

/** Gone from the database now, with its sources. There is nothing to recover. */
export async function forgetMemory(userId: string, id: string): Promise<void> {
  const rows = await db
    .delete(memoryItems)
    .where(and(eq(memoryItems.id, id), eq(memoryItems.userId, userId)))
    .returning({ id: memoryItems.id });
  if (rows.length === 0) throw notFound();
}

export async function forgetAllMemories(userId: string): Promise<number> {
  const rows = await db
    .delete(memoryItems)
    .where(eq(memoryItems.userId, userId))
    .returning({ id: memoryItems.id });
  return rows.length;
}

/** Keep: the only way a suggestion becomes an approved memory. */
export async function keepSuggestion(userId: string, id: string): Promise<void> {
  const rows = await db
    .update(memoryItems)
    .set({ approvalState: "APPROVED", updatedAt: new Date() })
    .where(
      and(
        eq(memoryItems.id, id),
        eq(memoryItems.userId, userId),
        eq(memoryItems.approvalState, "SUGGESTED"),
      ),
    )
    .returning({ id: memoryItems.id });
  if (rows.length === 0) throw notFound();
}

/** Dismiss: a suggestion is deleted, not kept. An approved memory is not touched here (use forget). */
export async function dismissSuggestion(userId: string, id: string): Promise<void> {
  const rows = await db
    .delete(memoryItems)
    .where(
      and(
        eq(memoryItems.id, id),
        eq(memoryItems.userId, userId),
        eq(memoryItems.approvalState, "SUGGESTED"),
      ),
    )
    .returning({ id: memoryItems.id });
  if (rows.length === 0) throw notFound();
}

/** Counts and last-use time change only for memories that were really put in a prompt. */
export async function recordMemoryUse(userId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(memoryItems)
    .set({ useCount: sql`${memoryItems.useCount} + 1`, lastUsedAt: new Date() })
    .where(and(eq(memoryItems.userId, userId), inArray(memoryItems.id, ids)));
}
