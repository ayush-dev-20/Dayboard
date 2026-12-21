import "server-only";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { devices, pushSubscriptions, session, sessionDevices } from "@/db/schema";
import { deviceLabel, MAX_DEVICES, RENAMES_PER_HOUR } from "@/lib/account/pure";
import { AppError } from "@/lib/errors";
import { revokeDevice as revokePush } from "@/lib/notifications/subscriptions";
import { describeUserAgent } from "@/lib/user-agent";

// Devices (V3 feature 12 §3). A device id is a label made by the browser, never a credential: every query is scoped to the
// signed-in person, and one person's rows are keyed (person, id), so another person's id reaches nothing.

const HOUR = 60 * 60 * 1000;

/**
 * Ties the current session to this browser's device. Answers `revoked` for a device the person removed, so the browser can
 * clear its local data and start as a new one.
 */
export async function registerDevice(
  userId: string,
  sessionId: string,
  deviceId: string,
  userAgent: string | null,
): Promise<{ status: "ok" | "revoked"; linked: boolean }> {
  const now = new Date();
  const platform = describeUserAgent(userAgent).device;
  const [existing] = await db
    .select({ revokedAt: devices.revokedAt, lastSeenAt: devices.lastSeenAt })
    .from(devices)
    .where(and(eq(devices.userId, userId), eq(devices.id, deviceId)));
  if (existing?.revokedAt) return { status: "revoked", linked: false };

  if (!existing) {
    await dropOldest(userId);
    await db
      .insert(devices)
      .values({ id: deviceId, userId, name: deviceLabel(userAgent), platform })
      .onConflictDoNothing();
  } else if (now.getTime() - existing.lastSeenAt.getTime() >= HOUR) {
    await db
      .update(devices)
      .set({ lastSeenAt: now, platform })
      .where(and(eq(devices.userId, userId), eq(devices.id, deviceId)));
  }
  const [before] = await db
    .select({ deviceId: sessionDevices.deviceId })
    .from(sessionDevices)
    .where(eq(sessionDevices.sessionId, sessionId));
  await db
    .insert(sessionDevices)
    .values({ sessionId, userId, deviceId })
    .onConflictDoUpdate({
      target: sessionDevices.sessionId,
      set: { deviceId },
      setWhere: eq(sessionDevices.userId, userId),
    });
  return { status: "ok", linked: before?.deviceId !== deviceId };
}

// A browser that loses its storage is a new device each time; keep the list bounded.
async function dropOldest(userId: string): Promise<void> {
  const rows = await db
    .select({ id: devices.id })
    .from(devices)
    .where(eq(devices.userId, userId))
    .orderBy(asc(devices.lastSeenAt));
  const extra = rows.slice(0, Math.max(0, rows.length - MAX_DEVICES + 1)).map((r) => r.id);
  if (extra.length === 0) return;
  await db.delete(devices).where(and(eq(devices.userId, userId), inArray(devices.id, extra)));
}

export type DeviceItem = {
  id: string;
  name: string;
  platform: string;
  lastSeenAt: Date;
  current: boolean;
  sessionCount: number;
  notifications: boolean;
};

export type UnknownSession = {
  sessionId: string;
  label: string;
  updatedAt: Date;
  current: boolean;
};

/** Devices with their live sessions and push state, plus sessions that are not tied to any device yet. */
export async function listDevices(
  userId: string,
  currentSessionId: string,
): Promise<{ devices: DeviceItem[]; unknown: UnknownSession[] }> {
  const [rows, sessions, push] = await Promise.all([
    db
      .select()
      .from(devices)
      .where(and(eq(devices.userId, userId), isNull(devices.revokedAt))),
    db
      .select({
        id: session.id,
        userAgent: session.userAgent,
        updatedAt: session.updatedAt,
        deviceId: sessionDevices.deviceId,
      })
      .from(session)
      .leftJoin(sessionDevices, eq(sessionDevices.sessionId, session.id))
      .where(and(eq(session.userId, userId), gt(session.expiresAt, new Date()))),
    db
      .select({ deviceId: pushSubscriptions.deviceId })
      .from(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, userId), isNull(pushSubscriptions.revokedAt))),
  ]);
  const pushing = new Set(push.map((p) => p.deviceId));
  const known = new Set(rows.map((r) => r.id));

  const items = rows.map((d) => {
    const mine = sessions.filter((s) => s.deviceId === d.id);
    const latest = Math.max(d.lastSeenAt.getTime(), ...mine.map((s) => s.updatedAt.getTime()));
    return {
      id: d.id,
      name: d.name,
      platform: d.platform,
      lastSeenAt: new Date(latest),
      current: mine.some((s) => s.id === currentSessionId),
      sessionCount: mine.length,
      notifications: pushing.has(d.id),
    };
  });
  items.sort(
    (a, b) =>
      Number(b.current) - Number(a.current) || b.lastSeenAt.getTime() - a.lastSeenAt.getTime(),
  );

  const unknown = sessions
    .filter((s) => !s.deviceId || !known.has(s.deviceId))
    .map((s) => ({
      sessionId: s.id,
      label: deviceLabel(s.userAgent),
      updatedAt: s.updatedAt,
      current: s.id === currentSessionId,
    }))
    .sort((a, b) => Number(b.current) - Number(a.current));
  return { devices: items, unknown };
}

async function owned(userId: string, deviceId: string) {
  const [row] = await db
    .select()
    .from(devices)
    .where(and(eq(devices.userId, userId), eq(devices.id, deviceId), isNull(devices.revokedAt)));
  if (!row) throw new AppError("NOT_FOUND");
  return row;
}

/** Thirty renames an hour, counted on the row. */
export async function renameDevice(userId: string, deviceId: string, name: string): Promise<void> {
  await owned(userId, deviceId);
  const fresh = sql`(${devices.renameWindowAt} is null or ${devices.renameWindowAt} < now() - interval '1 hour')`;
  const rows = await db
    .update(devices)
    .set({
      name,
      renameWindowAt: sql`case when ${fresh} then now() else ${devices.renameWindowAt} end`,
      renameCount: sql`case when ${fresh} then 1 else ${devices.renameCount} + 1 end`,
    })
    .where(
      and(
        eq(devices.userId, userId),
        eq(devices.id, deviceId),
        sql`(${fresh} or ${devices.renameCount} < ${RENAMES_PER_HOUR})`,
      ),
    )
    .returning({ id: devices.id });
  if (rows.length === 0) {
    throw new AppError("RATE_LIMITED", "Too many renames. Try again in a while.");
  }
}

/** The tokens of one device's sessions, never the current one. The caller revokes them through Better Auth. */
export async function deviceSessionTokens(
  userId: string,
  deviceId: string,
  currentSessionId: string,
): Promise<string[]> {
  await owned(userId, deviceId);
  const rows = await db
    .select({ id: session.id, token: session.token })
    .from(sessionDevices)
    .innerJoin(session, eq(session.id, sessionDevices.sessionId))
    .where(
      and(
        eq(sessionDevices.userId, userId),
        eq(sessionDevices.deviceId, deviceId),
        eq(session.userId, userId),
      ),
    );
  return rows.filter((r) => r.id !== currentSessionId).map((r) => r.token);
}

export async function isCurrentDevice(
  userId: string,
  deviceId: string,
  currentSessionId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ deviceId: sessionDevices.deviceId })
    .from(sessionDevices)
    .where(and(eq(sessionDevices.sessionId, currentSessionId), eq(sessionDevices.userId, userId)));
  return row?.deviceId === deviceId;
}

/** Stops push to a device and marks it removed. Its sessions are revoked by the caller. */
export async function markDeviceRemoved(userId: string, deviceId: string): Promise<void> {
  await owned(userId, deviceId);
  await revokePush(userId, deviceId);
  await db
    .update(devices)
    .set({ revokedAt: new Date() })
    .where(and(eq(devices.userId, userId), eq(devices.id, deviceId)));
}

export async function turnOffDeviceNotifications(userId: string, deviceId: string): Promise<void> {
  await owned(userId, deviceId);
  await revokePush(userId, deviceId);
}

/** Drops a past device (no sessions, no push) from the list for good. */
export async function forgetDevice(userId: string, deviceId: string): Promise<void> {
  const { devices: list } = await listDevices(userId, "");
  const item = list.find((d) => d.id === deviceId);
  if (!item) throw new AppError("NOT_FOUND");
  if (item.sessionCount > 0 || item.notifications) {
    throw new AppError("CONFLICT", "Sign this device out first.");
  }
  await db.delete(devices).where(and(eq(devices.userId, userId), eq(devices.id, deviceId)));
}
