import "server-only";
import { and, count, eq, gte, isNull, lte, sql } from "drizzle-orm";
import { db } from "@/db/client";
import {
  attachments,
  calendarAccounts,
  comments,
  dataExports,
  deletionLedger,
  invitations,
  pendingDeletions,
  securityEvents,
  user,
  verification,
  voiceCaptures,
} from "@/db/schema";
import { DELETION_REQUESTS_PER_DAY, deletionDate } from "@/lib/account/pure";
import { disconnectAccount } from "@/lib/calendar/store";
import { sendEmail } from "@/lib/email";
import { deletionScheduledMessage } from "@/lib/email/templates";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { getStorage } from "@/lib/storage";
import { userPrefixes } from "@/lib/storage/keys";
import { revokeAllTokens } from "@/modules/agents/mcp/tokens";
import { recordSecurityEvent } from "./security";

// Sessions and users belong to Better Auth, so they are removed through it. It is loaded when needed: the job handlers
// import this file, and nothing else here needs the whole auth setup.
const authContext = async () => (await import("@/lib/auth")).auth.$context;

// Deleting an account (V3 feature 12 §7, ADR 0023). Asking for it signs the person out everywhere and starts seven days
// in which signing in and cancelling keeps everything. After that a scheduled job removes it all, and can be run again
// if it stops half way.

export type PendingDeletion = { executeAfter: string };

export async function getPendingDeletion(userId: string): Promise<PendingDeletion | null> {
  const [row] = await db
    .select({ executeAfter: pendingDeletions.executeAfter })
    .from(pendingDeletions)
    .where(and(eq(pendingDeletions.userId, userId), isNull(pendingDeletions.cancelledAt)));
  return row ? { executeAfter: row.executeAfter.toISOString() } : null;
}

export async function requestDeletion(
  userId: string,
  request: { userAgent: string | null; ipAddress: string | null },
  now: Date = new Date(),
): Promise<Date> {
  const [asked] = await db
    .select({ n: count() })
    .from(securityEvents)
    .where(
      and(
        eq(securityEvents.userId, userId),
        eq(securityEvents.kind, "DELETE_REQUESTED"),
        gte(securityEvents.createdAt, new Date(now.getTime() - 86_400_000)),
      ),
    );
  if ((asked?.n ?? 0) >= DELETION_REQUESTS_PER_DAY) {
    throw new AppError("RATE_LIMITED", "Too many deletion requests today. Try again tomorrow.");
  }
  const [person] = await db.select({ email: user.email }).from(user).where(eq(user.id, userId));
  if (!person) throw new AppError("NOT_FOUND", "That account isn't available.");

  const executeAfter = deletionDate(now);
  await db
    .insert(pendingDeletions)
    .values({ userId, requestedAt: now, executeAfter })
    .onConflictDoUpdate({
      target: pendingDeletions.userId,
      // A second request while one is waiting keeps the first date.
      set: {
        requestedAt: sql`case when ${pendingDeletions.cancelledAt} is null then ${pendingDeletions.requestedAt} else excluded.requested_at end`,
        executeAfter: sql`case when ${pendingDeletions.cancelledAt} is null then ${pendingDeletions.executeAfter} else excluded.execute_after end`,
        cancelledAt: null,
      },
    });
  const [kept] = await db
    .select({ executeAfter: pendingDeletions.executeAfter })
    .from(pendingDeletions)
    .where(eq(pendingDeletions.userId, userId));

  await recordSecurityEvent(userId, "DELETE_REQUESTED", request);
  // Signed out everywhere, and nothing else may keep acting for them.
  await (await authContext()).internalAdapter.deleteUserSessions(userId);
  await revokeAllTokens(userId);

  sendEmail(
    deletionScheduledMessage({
      to: person.email,
      url: `${env.NEXT_PUBLIC_APP_URL}/sign-in`,
      date: new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" }).format(
        kept!.executeAfter,
      ),
    }),
  );
  return kept!.executeAfter;
}

export async function cancelDeletion(
  userId: string,
  request: { userAgent: string | null; ipAddress: string | null },
  now: Date = new Date(),
): Promise<void> {
  const [row] = await db
    .update(pendingDeletions)
    .set({ cancelledAt: now })
    .where(
      and(
        eq(pendingDeletions.userId, userId),
        isNull(pendingDeletions.cancelledAt),
        isNull(pendingDeletions.startedAt),
      ),
    )
    .returning({ userId: pendingDeletions.userId });
  if (!row) throw new AppError("CONFLICT", "There's no deletion to cancel.");
  await recordSecurityEvent(userId, "DELETE_CANCELLED", request);
}

/** Deletes every account whose seven days have passed. One failing account doesn't stop the others. */
export async function runDueDeletions(
  now: Date = new Date(),
): Promise<{ deleted: number; failed: number }> {
  const due = await db
    .select({ userId: pendingDeletions.userId })
    .from(pendingDeletions)
    .where(and(isNull(pendingDeletions.cancelledAt), lte(pendingDeletions.executeAfter, now)))
    .limit(20);
  let deleted = 0;
  let failed = 0;
  for (const { userId } of due) {
    // From here on it can't be cancelled. A row already started (a run that died) is picked up again.
    const [claimed] = await db
      .update(pendingDeletions)
      .set({ startedAt: now })
      .where(and(eq(pendingDeletions.userId, userId), isNull(pendingDeletions.cancelledAt)))
      .returning({ userId: pendingDeletions.userId });
    if (!claimed) continue;
    try {
      await sweepUser(userId);
      deleted += 1;
    } catch (error) {
      failed += 1;
      logger.error("account deletion failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  return { deleted, failed };
}

async function deleteFiles(userId: string): Promise<void> {
  const storage = getStorage();
  if (!storage) return;
  const named = await Promise.all([
    db
      .select({ key: attachments.storageKey })
      .from(attachments)
      .where(eq(attachments.userId, userId)),
    db
      .select({ key: voiceCaptures.storageKey })
      .from(voiceCaptures)
      .where(eq(voiceCaptures.userId, userId)),
    db
      .select({ key: dataExports.objectKey })
      .from(dataExports)
      .where(eq(dataExports.userId, userId)),
  ]);
  const keys = new Set(named.flat().flatMap((r) => (r.key ? [r.key] : [])));
  // Anything under their prefixes that no row names (an upload that never finished) goes too.
  for (const prefix of userPrefixes(userId)) {
    for (const key of await storage.list(prefix)) keys.add(key);
  }
  for (const key of keys) await storage.delete(key);
}

export async function sweepUser(userId: string): Promise<void> {
  const [person] = await db.select({ email: user.email }).from(user).where(eq(user.id, userId));
  if (!person) return;
  const email = person.email.toLowerCase();

  // Files first: once the rows are gone, nothing would say which files were theirs.
  await deleteFiles(userId);

  const calendars = await db
    .select({ id: calendarAccounts.id })
    .from(calendarAccounts)
    .where(eq(calendarAccounts.userId, userId));
  for (const calendar of calendars) {
    // Best effort: the provider may be unreachable or not set up any more. The rows go with the account either way.
    await disconnectAccount(userId, calendar.id).catch(() => undefined);
  }

  await db.transaction(async (tx) => {
    // Others' comments stay, without saying who was mentioned.
    await tx
      .update(comments)
      .set({
        body: sql`replace(${comments.body}, ${`@[${userId}]`}, 'Former member')`,
        mentions: sql`array_remove(${comments.mentions}, ${userId}::uuid)`,
      })
      .where(
        sql`${userId}::uuid = any(${comments.mentions}) or strpos(${comments.body}, ${`@[${userId}]`}) > 0`,
      );
    await tx.delete(verification).where(
      sql`strpos(${verification.identifier}, ${userId}) > 0 or strpos(${verification.value}, ${userId}) > 0
        or lower(${verification.identifier}) = ${email} or lower(${verification.value}) = ${email}
        or strpos(lower(${verification.value}), ${`"${email}"`}) > 0`,
    );
    await tx.delete(invitations).where(eq(invitations.inviteeEmail, email));
  });
  // Everything else goes with the user row.
  await (await authContext()).internalAdapter.deleteUser(userId);
  // One line saying that an account was deleted, with nothing about whose.
  await db.insert(deletionLedger).values({});
}
