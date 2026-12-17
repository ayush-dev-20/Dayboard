import "server-only";
import { and, desc, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db/client";
import {
  agentRuns,
  automations,
  commentThreads,
  comments,
  notes,
  notifications,
  projects,
  tasks,
  user,
  userPreferences,
} from "@/db/schema";
import { getEmailSender, mentionMessage } from "@/lib/email";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { MENTION_EMAIL_WINDOW_MS } from "@/lib/comments/rules";
import { resolveAccess } from "@/modules/permissions/access";
import { peopleWithAccess } from "@/modules/permissions/editors";

// The notification centre (V3 feature 06 §2, §4, §6). A row says who, what kind and which item; it never holds text or a
// title. The list loads the rest fresh and applies the access check, so a person whose access ended sees "No longer
// available". Rows are created in the comment's own transaction.

type Executor = Pick<typeof db, "select" | "insert" | "update" | "delete" | "execute">;
type Target = "NOTE" | "TASK";
type Resource = Target | "PROJECT" | "AUTOMATION" | "AGENT_RUN";

export type NotificationKind =
  | "COMMENT_MENTION"
  | "COMMENT_REPLY"
  | "COMMENT_ON_YOUR_ITEM"
  | "SHARE_INVITE"
  | "SHARE_ROLE_CHANGED"
  | "SHARE_REMOVED"
  | "AUTOMATION_NOTIFY"
  | "AUTOMATION_APPROVAL"
  | "AUTOMATION_DISABLED"
  | "AGENT_APPROVAL"
  | "AGENT_FAILED";

const STRENGTH: Record<string, number> = {
  COMMENT_MENTION: 3,
  COMMENT_REPLY: 2,
  COMMENT_ON_YOUR_ITEM: 1,
};

/**
 * Who is told about a comment, and how (pure): each mentioned person; people already in the thread; the item's owner.
 * One kind per person, the strongest; nobody is told about their own comment; only people who still have access.
 */
export function recipientsFor(input: {
  authorId: string;
  mentions: string[];
  threadPeople: string[];
  ownerId: string;
  withAccess: ReadonlySet<string>;
}): Map<string, NotificationKind> {
  const out = new Map<string, NotificationKind>();
  const add = (id: string, kind: NotificationKind) => {
    if (id === input.authorId || !input.withAccess.has(id)) return;
    const have = out.get(id);
    if (!have || STRENGTH[kind]! > STRENGTH[have]!) out.set(id, kind);
  };
  for (const id of input.mentions) add(id, "COMMENT_MENTION");
  for (const id of input.threadPeople) add(id, "COMMENT_REPLY");
  add(input.ownerId, "COMMENT_ON_YOUR_ITEM");
  return out;
}

/** Writes the notifications for one comment. Called inside the comment's transaction. */
export async function notifyForComment(
  executor: Executor,
  input: {
    commentId: string;
    threadId: string;
    target: Target;
    targetId: string;
    authorId: string;
    ownerId: string;
    mentions: string[];
  },
): Promise<string[]> {
  const people = await peopleWithAccess(input.target, input.targetId);
  const earlier = await executor
    .select({ authorId: comments.authorId })
    .from(comments)
    .where(and(eq(comments.threadId, input.threadId), isNull(comments.deletedAt)));
  const [thread] = await executor
    .select({ createdBy: commentThreads.createdBy })
    .from(commentThreads)
    .where(eq(commentThreads.id, input.threadId));
  const threadPeople = [
    ...earlier.flatMap((c) => (c.authorId ? [c.authorId] : [])),
    ...(thread?.createdBy ? [thread.createdBy] : []),
  ];
  const recipients = recipientsFor({
    authorId: input.authorId,
    mentions: input.mentions,
    threadPeople,
    ownerId: input.ownerId,
    withAccess: new Set(people.map((p) => p.userId)),
  });
  if (recipients.size === 0) return [];
  await executor
    .insert(notifications)
    .values(
      [...recipients].map(([userId, kind]) => ({
        userId,
        kind,
        threadId: input.threadId,
        commentId: input.commentId,
        resourceType: input.target,
        resourceId: input.targetId,
        actorId: input.authorId,
      })),
    )
    .onConflictDoNothing();
  return [...recipients].filter(([, kind]) => kind === "COMMENT_MENTION").map(([id]) => id);
}

/** The optional mention email: off unless the person chose it, one per ten minutes, no text and no title. */
export async function emailMentions(
  mentioned: string[],
  input: { commentId: string; actorId: string; target: Target; targetId: string },
  now = new Date(),
): Promise<void> {
  if (mentioned.length === 0) return;
  try {
    const [actor] = await db
      .select({ name: user.name })
      .from(user)
      .where(eq(user.id, input.actorId));
    const rows = await db
      .select({ id: user.id, email: user.email })
      .from(user)
      .innerJoin(userPreferences, eq(userPreferences.userId, user.id))
      .where(
        and(
          inArray(user.id, mentioned),
          eq(userPreferences.emailOnMention, true),
          eq(user.emailVerified, true),
        ),
      );
    const since = new Date(now.getTime() - MENTION_EMAIL_WINDOW_MS);
    for (const person of rows) {
      const [recent] = await db
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(eq(notifications.userId, person.id), gt(notifications.emailedAt, since)))
        .limit(1);
      if (recent) continue;
      const base = env.BETTER_AUTH_URL.replace(/\/$/, "");
      const path = input.target === "NOTE" ? "notes" : "tasks";
      await getEmailSender().send(
        mentionMessage({
          to: person.email,
          actorName: actor?.name ?? "Someone",
          kind: input.target === "NOTE" ? "note" : "task",
          url: `${base}/${path}/${input.targetId}?comment=${input.commentId}`,
        }),
      );
      await db
        .update(notifications)
        .set({ emailedAt: now })
        .where(
          and(eq(notifications.userId, person.id), eq(notifications.commentId, input.commentId)),
        );
    }
  } catch (error) {
    // The notification is already in the list; a failed email only means no email.
    logger.warn("mention email failed", { error: error instanceof Error ? error.name : "unknown" });
  }
}

// --- the list --------------------------------------------------------------------------------------------------------

export type NotificationDTO = {
  id: string;
  kind: NotificationKind;
  actorName: string | null;
  resourceType: Resource;
  resourceId: string;
  /** The item's title when the person can still see it; null reads "No longer available". */
  title: string | null;
  available: boolean;
  /** Where it opens (null when not available). */
  href: string | null;
  read: boolean;
  createdAt: string;
};

const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export async function countUnread(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  return row?.n ?? 0;
}

export async function listNotifications(
  userId: string,
  options: { limit?: number; unreadOnly?: boolean } = {},
  now = new Date(),
): Promise<NotificationDTO[]> {
  // Retention is 90 days: until a worker prunes, old rows are removed as the list is read.
  await db
    .delete(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        lt(notifications.createdAt, new Date(now.getTime() - RETENTION_MS)),
      ),
    );
  const rows = await db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        options.unreadOnly ? isNull(notifications.readAt) : undefined,
      ),
    )
    .orderBy(desc(notifications.createdAt))
    .limit(options.limit ?? 30);
  if (rows.length === 0) return [];

  const actorIds = [...new Set(rows.flatMap((r) => (r.actorId ? [r.actorId] : [])))];
  const actors = actorIds.length
    ? await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, actorIds))
    : [];
  const actorName = new Map(actors.map((a) => [a.id, a.name]));

  const out: NotificationDTO[] = [];
  for (const row of rows) {
    const type = row.resourceType as Resource;
    const base = {
      id: row.id,
      kind: row.kind as NotificationKind,
      actorName: row.actorId ? (actorName.get(row.actorId) ?? "Former member") : null,
      resourceType: type,
      resourceId: row.resourceId,
      read: row.readAt !== null,
      createdAt: row.createdAt.toISOString(),
    };
    // An invitation opens the Shared page, where it is answered; it names no title.
    if (row.kind === "SHARE_INVITE") {
      out.push({ ...base, title: null, available: true, href: "/shared" });
      continue;
    }
    // An automation's own notices (V3 feature 08): the name is loaded fresh, and a deleted automation reads "No longer available".
    if (type === "AUTOMATION") {
      const [a] = await db
        .select({ name: automations.name, deletedAt: automations.deletedAt })
        .from(automations)
        .where(and(eq(automations.id, row.resourceId), eq(automations.userId, userId)));
      const live = a && !a.deletedAt;
      const tab = row.kind === "AUTOMATION_APPROVAL" ? "?tab=approvals" : "";
      out.push({
        ...base,
        title: live ? a.name : null,
        available: Boolean(live),
        href: live ? `/automations${tab}` : null,
      });
      continue;
    }
    // An agent run's notices (V3 feature 09): the run's goal is the person's own text and is never shown here.
    if (type === "AGENT_RUN") {
      const [r] = await db
        .select({ id: agentRuns.id })
        .from(agentRuns)
        .where(and(eq(agentRuns.id, row.resourceId), eq(agentRuns.userId, userId)));
      out.push({
        ...base,
        title: null,
        available: Boolean(r),
        href: r ? `/assistant?mode=run&run=${r.id}` : null,
      });
      continue;
    }
    const access = await resolveAccess(userId, type, row.resourceId);
    let title: string | null = null;
    if (access.role !== null) {
      if (type === "NOTE") {
        const [n] = await db
          .select({ title: notes.title, deletedAt: notes.deletedAt })
          .from(notes)
          .where(eq(notes.id, row.resourceId));
        title = n && !n.deletedAt ? n.title || "Untitled" : null;
      } else if (type === "TASK") {
        const [t] = await db
          .select({ title: tasks.title, deletedAt: tasks.deletedAt })
          .from(tasks)
          .where(eq(tasks.id, row.resourceId));
        title = t && !t.deletedAt ? t.title : null;
      } else {
        const [p] = await db
          .select({ title: projects.name, deletedAt: projects.deletedAt })
          .from(projects)
          .where(eq(projects.id, row.resourceId));
        title = p && !p.deletedAt ? p.title : null;
      }
    }
    const available = title !== null;
    const path = type === "NOTE" ? "notes" : type === "TASK" ? "tasks" : "projects";
    out.push({
      ...base,
      title,
      available,
      href: available
        ? `/${path}/${row.resourceId}${row.commentId ? `?comment=${row.commentId}` : ""}`
        : null,
    });
  }
  return out;
}

export async function markRead(userId: string, input: { ids?: string[]; all?: boolean }) {
  const where = and(
    eq(notifications.userId, userId),
    isNull(notifications.readAt),
    input.all
      ? undefined
      : inArray(
          notifications.id,
          input.ids?.length ? input.ids : ["00000000-0000-0000-0000-000000000000"],
        ),
  );
  await db.update(notifications).set({ readAt: new Date() }).where(where);
}

/** A sharing event for the list (feature 04's invitation, role change and removal). Ids only; never a title. */
export async function notifyShare(input: {
  userId: string;
  kind: "SHARE_INVITE" | "SHARE_ROLE_CHANGED" | "SHARE_REMOVED";
  resourceType: "PROJECT" | "NOTE";
  resourceId: string;
  actorId: string;
}) {
  await db.insert(notifications).values({
    userId: input.userId,
    kind: input.kind,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    actorId: input.actorId,
  });
}
