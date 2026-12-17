import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
// Relative imports: drizzle-kit loads this file without the `@/` alias.
import { uuidv7 } from "../../lib/ids";
import { user } from "./auth";

// Memory controls (V3 feature 10, docs/decisions/0030). A memory is a short statement the person chose to keep. Memory text is
// the person's own private text: it is never logged and never copied into usage, step or audit rows.

export const MEMORY_CATEGORIES = [
  "WORK_STYLE",
  "PROJECTS",
  "PEOPLE",
  "PREFERENCES",
  "ROUTINES",
  "OTHER",
] as const;
export const MEMORY_STATES = ["SUGGESTED", "APPROVED"] as const;
export const MEMORY_ORIGINS = ["MANUAL", "CHAT", "SUGGESTION"] as const;
export const MEMORY_SOURCE_TYPES = ["NOTE", "TASK", "PROJECT", "CHAT", "MANUAL"] as const;

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const memoryItems = pgTable(
  "memory_items",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    category: text("category").notNull(),
    text: text("text").notNull(),
    // Only APPROVED memories are ever used. A dismissed suggestion is deleted, not kept.
    approvalState: text("approval_state").notNull().default("APPROVED"),
    origin: text("origin").notNull().default("MANUAL"),
    // 0 to 1, suggestions only; shown as the words "Likely" / "Maybe".
    confidence: real("confidence"),
    // Who proposed a suggestion: { model?, promptVersion? }.
    quality: jsonb("quality").$type<{ model?: string; promptVersion?: string }>(),
    enabled: boolean("enabled").notNull().default(true),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    useCount: integer("use_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("memory_items_user_state_category_idx").on(t.userId, t.approvalState, t.category),
    // The same words in the same category are one memory.
    uniqueIndex("memory_items_user_category_text_idx").on(
      t.userId,
      t.category,
      sql`lower(${t.text})`,
    ),
    check("memory_items_category", sql`${t.category} in (${list(MEMORY_CATEGORIES)})`),
    check("memory_items_state", sql`${t.approvalState} in (${list(MEMORY_STATES)})`),
    check("memory_items_origin", sql`${t.origin} in (${list(MEMORY_ORIGINS)})`),
    check("memory_items_text_length", sql`char_length(${t.text}) between 1 and 300`),
    check(
      "memory_items_confidence",
      sql`${t.confidence} is null or (${t.confidence} >= 0 and ${t.confidence} <= 1)`,
    ),
  ],
);

export const memorySources = pgTable(
  "memory_sources",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    memoryId: uuid("memory_id")
      .notNull()
      .references(() => memoryItems.id, { onDelete: "cascade" }),
    sourceType: text("source_type").notNull(),
    // Null for a chat or a manual entry. Not a foreign key: a deleted note leaves the row, and the page says so.
    sourceId: uuid("source_id"),
    // A snapshot, so the memory can say where it came from after the item changes.
    sourceTitle: text("source_title"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("memory_sources_memory_idx").on(t.memoryId),
    check("memory_sources_type", sql`${t.sourceType} in (${list(MEMORY_SOURCE_TYPES)})`),
    check(
      "memory_sources_title_length",
      sql`${t.sourceTitle} is null or char_length(${t.sourceTitle}) <= 120`,
    ),
  ],
);

export const memoryPreferences = pgTable("memory_preferences", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  // A new account remembers nothing until the person turns this on.
  memoryEnabled: boolean("memory_enabled").notNull().default(false),
  // Category → on/off. A category missing from the map is on.
  categoriesEnabled: jsonb("categories_enabled")
    .$type<Record<string, boolean>>()
    .notNull()
    .default({}),
  // The AI may propose memories only when the person allows it.
  suggestionsEnabled: boolean("suggestions_enabled").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type MemoryItem = typeof memoryItems.$inferSelect;
export type MemorySource = typeof memorySources.$inferSelect;
export type MemoryPreferences = typeof memoryPreferences.$inferSelect;
