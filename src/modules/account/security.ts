import "server-only";
import { and, desc, eq, lt } from "drizzle-orm";
import { db } from "@/db/client";
import { securityEvents, type SecurityEventKind } from "@/db/schema";
import { deviceLabel, ipPrefix, SECURITY_EVENT_DAYS } from "@/lib/account/pure";
import { logger } from "@/lib/logger";

// Recent security activity (V3 feature 12 §4). Written after the fact, by sign-in hooks and by our own actions. A failure to
// record one never fails what the person did. No email address, token or raw user-agent is ever stored.

export async function recordSecurityEvent(
  userId: string,
  kind: SecurityEventKind,
  from: { userAgent?: string | null; ipAddress?: string | null } = {},
): Promise<void> {
  try {
    await db.insert(securityEvents).values({
      userId,
      kind,
      deviceLabel: from.userAgent ? deviceLabel(from.userAgent) : null,
      ipPrefix: ipPrefix(from.ipAddress?.split(",")[0]),
    });
  } catch (error) {
    logger.warn("security event not recorded", { kind, error });
  }
}

/** Where a request came from, for an event. Caddy and the host put the client's address first. */
export function requestOrigin(headers: Headers): {
  userAgent: string | null;
  ipAddress: string | null;
} {
  return {
    userAgent: headers.get("user-agent"),
    ipAddress: headers.get("x-forwarded-for")?.split(",")[0] ?? headers.get("x-real-ip"),
  };
}

const cutoff = () => new Date(Date.now() - SECURITY_EVENT_DAYS * 24 * 60 * 60 * 1000);

/** The person's latest events. Old ones are deleted on read, and by the daily prune. */
export async function listSecurityEvents(userId: string, limit = 15) {
  await db
    .delete(securityEvents)
    .where(and(eq(securityEvents.userId, userId), lt(securityEvents.createdAt, cutoff())));
  return db
    .select({
      id: securityEvents.id,
      kind: securityEvents.kind,
      deviceLabel: securityEvents.deviceLabel,
      ipPrefix: securityEvents.ipPrefix,
      createdAt: securityEvents.createdAt,
    })
    .from(securityEvents)
    .where(eq(securityEvents.userId, userId))
    .orderBy(desc(securityEvents.createdAt), desc(securityEvents.id))
    .limit(limit);
}

export async function pruneSecurityEvents(): Promise<number> {
  const rows = await db
    .delete(securityEvents)
    .where(lt(securityEvents.createdAt, cutoff()))
    .returning({ id: securityEvents.id });
  return rows.length;
}
