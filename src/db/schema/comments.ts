import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
// Relative imports: drizzle-kit loads this file without the `@/` alias.
import { uuidv7 } from "../../lib/ids";
import { user } from "./auth";

// Comments, mentions and the notification centre (V3 feature 06 §2). Threads point at a note or a task by id with no
// foreign key (two targets); every read joins to the live item, so Trash hides a thread and a restore brings it back, and
// the permanent-delete paths remove them. Kinds and statuses are text with a check, like the other V3 tables.

export const COMMENT_TARGETS = ["NOTE", "TASK"] as const;
export const THREAD_STATUSES = ["OPEN", "RESOLVED"] as const;
export const NOTIFICATION_KINDS = [
  "COMMENT_MENTION",
  "COMMENT_REPLY",
  "COMMENT_ON_YOUR_ITEM",
  "SHARE_INVITE",
  "SHARE_ROLE_CHANGED",
  "SHARE_REMOVED",
  "AUTOMATION_NOTIFY",
  "AUTOMATION_APPROVAL",
  "AUTOMATION_DISABLED",
  "AGENT_APPROVAL",
  "AGENT_FAILED",
] as const;

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const commentThreads = pgTable(
  "comment_threads",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    // The item's owner: the workspace the thread belongs to. Deleting the owner deletes their threads.
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    targetType: text("target_type").notNull(),
    targetId: uuid("target_id").notNull(),
    // The stable id of a block in the note or description; null is the whole item.
    anchorBlockId: text("anchor_block_id"),
    // The block's text when the thread began, so the thread still reads if the block is edited or deleted.
    anchorQuote: text("anchor_quote"),
    status: text("status").notNull().default("OPEN"),
    resolvedBy: uuid("resolved_by").references(() => user.id, { onDelete: "set null" }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    lastCommentAt: timestamp("last_comment_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("comment_threads_target", sql`${t.targetType} in (${list(COMMENT_TARGETS)})`),
    check("comment_threads_status", sql`${t.status} in (${list(THREAD_STATUSES)})`),
    check(
      "comment_threads_quote_length",
      sql`${t.anchorQuote} is null or char_length(${t.anchorQuote}) <= 200`,
    ),
    index("comment_threads_target_idx").on(t.targetType, t.targetId, t.status),
    index("comment_threads_owner_idx").on(t.ownerId, t.lastCommentAt.desc()),
  ],
);

export const comments = pgTable(
  "comments",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => commentThreads.id, { onDelete: "cascade" }),
    // Null after the author's account is deleted: shown as "Former member".
    authorId: uuid("author_id").references(() => user.id, { onDelete: "set null" }),
    // Plain text. A mention is the token `@[user-id]`, shown as the person's name.
    body: text("body").notNull(),
    // Derived on the server from the tokens, each checked to have access.
    mentions: uuid("mentions")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    // A system reply such as "Task created" (no author needed to edit it).
    system: text("system"),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("comments_body_length", sql`char_length(${t.body}) between 1 and 2000`),
    index("comments_thread_created_idx").on(t.threadId, t.createdAt),
    index("comments_author_created_idx").on(t.authorId, t.createdAt.desc()),
  ],
);

// The in-app list. No comment text or titles are stored here: the list loads them fresh and applies the access check, so a
// person whose access ended sees "No longer available".
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    threadId: uuid("thread_id").references(() => commentThreads.id, { onDelete: "cascade" }),
    commentId: uuid("comment_id").references(() => comments.id, { onDelete: "cascade" }),
    resourceType: text("resource_type").notNull(),
    resourceId: uuid("resource_id").notNull(),
    actorId: uuid("actor_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    readAt: timestamp("read_at", { withTimezone: true }),
    // When the mention email went out (at most one per person per 10 minutes).
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
  },
  (t) => [
    check("notifications_kind", sql`${t.kind} in (${list(NOTIFICATION_KINDS)})`),
    // One notification per person per comment: the strongest kind wins.
    uniqueIndex("notifications_user_comment_idx")
      .on(t.userId, t.commentId)
      .where(sql`${t.commentId} is not null`),
    index("notifications_user_unread_idx").on(t.userId, t.readAt, t.createdAt.desc()),
  ],
);

export type CommentThread = typeof commentThreads.$inferSelect;
export type Comment = typeof comments.$inferSelect;
export type Notification = typeof notifications.$inferSelect;
