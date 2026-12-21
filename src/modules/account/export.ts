import "server-only";
import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { dataExports, user } from "@/db/schema";
import { EXPORT_LIFETIME_HOURS } from "@/lib/account/pure";
import { sendEmail } from "@/lib/email";
import { exportReadyMessage } from "@/lib/email/templates";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { enqueue } from "@/lib/jobs/enqueue";
import { logger } from "@/lib/logger";
import { getStorage } from "@/lib/storage";
import { createExportKey } from "@/lib/storage/keys";
import { buildExport } from "./export-build";
import { recordSecurityEvent } from "./security";

// The data export (V3 feature 12 §6, ADR 0023). A request records a row and a job, and is also run at once with `after()`,
// because a host that only ticks every few hours would otherwise keep the person waiting. Both claim the row first, so
// only one of them ever builds it.

const HOUR = 3_600_000;
const STALE_MINUTES = 15;

export type ExportItem = {
  id: string;
  status: "QUEUED" | "RUNNING" | "READY" | "FAILED" | "EXPIRED";
  sizeBytes: number | null;
  requestedAt: string;
  expiresAt: string | null;
};

function toItem(row: typeof dataExports.$inferSelect, now: Date): ExportItem {
  const expired = row.status === "READY" && row.expiresAt !== null && row.expiresAt <= now;
  return {
    id: row.id,
    status: expired ? "EXPIRED" : (row.status as ExportItem["status"]),
    sizeBytes: row.sizeBytes,
    requestedAt: row.requestedAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}

export async function latestExport(
  userId: string,
  now: Date = new Date(),
): Promise<ExportItem | null> {
  const [row] = await db
    .select()
    .from(dataExports)
    .where(eq(dataExports.userId, userId))
    .orderBy(desc(dataExports.requestedAt))
    .limit(1);
  return row ? toItem(row, now) : null;
}

/** One export a day, and one at a time. A failed one doesn't count. */
export async function requestExport(userId: string, now: Date = new Date()): Promise<string> {
  if (!getStorage()) {
    throw new AppError("VALIDATION_ERROR", "Exports need file storage, which isn't set up here.");
  }
  return db.transaction(async (tx) => {
    // Two clicks at once must not make two exports.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`export:${userId}`}, 0))`);
    const [last] = await tx
      .select()
      .from(dataExports)
      .where(eq(dataExports.userId, userId))
      .orderBy(desc(dataExports.requestedAt))
      .limit(1);
    if (
      last &&
      last.status !== "FAILED" &&
      last.requestedAt.getTime() > now.getTime() - 24 * HOUR
    ) {
      throw new AppError(
        "RATE_LIMITED",
        last.status === "QUEUED" || last.status === "RUNNING"
          ? "Your export is already being made."
          : "You can ask for one export a day.",
      );
    }
    const [row] = await tx
      .insert(dataExports)
      .values({ userId, requestedAt: now })
      .returning({ id: dataExports.id });
    await enqueue(tx, {
      type: "account.export",
      userId,
      payload: { exportId: row!.id },
      dedupeKey: `account.export:${userId}`,
      maxAttempts: 3,
    });
    return row!.id;
  });
}

/** Builds the file. Safe to call more than once: only the caller that claims the row does the work. */
export async function runExport(
  userId: string,
  exportId: string,
  now: Date = new Date(),
): Promise<void> {
  const mine = and(eq(dataExports.id, exportId), eq(dataExports.userId, userId));
  const [claimed] = await db
    .update(dataExports)
    .set({ status: "RUNNING", errorCode: null })
    .where(
      and(
        mine,
        or(
          inArray(dataExports.status, ["QUEUED", "FAILED"]),
          // Its builder died. A run takes far less than this.
          and(
            eq(dataExports.status, "RUNNING"),
            lt(dataExports.requestedAt, new Date(now.getTime() - STALE_MINUTES * 60_000)),
          ),
        ),
      ),
    )
    .returning({ id: dataExports.id });
  if (!claimed) return;

  const storage = getStorage();
  const key = createExportKey(userId, exportId);
  try {
    if (!storage) throw new AppError("VALIDATION_ERROR", "File storage isn't set up.");
    const { zip } = await buildExport(userId, storage, now);
    await storage.put(key, zip, "application/zip");
    const readyAt = new Date();
    const [done] = await db
      .update(dataExports)
      .set({
        status: "READY",
        objectKey: key,
        sizeBytes: zip.byteLength,
        readyAt,
        expiresAt: new Date(readyAt.getTime() + EXPORT_LIFETIME_HOURS * HOUR),
      })
      .where(mine)
      .returning({ id: dataExports.id });
    // The row went while we worked (the account was deleted): leave nothing behind.
    if (!done) return void (await storage.delete(key));
  } catch (error) {
    await db.update(dataExports).set({ status: "FAILED", errorCode: "BUILD_FAILED" }).where(mine);
    logger.error("account export failed", {
      exportId,
      error: error instanceof Error ? error.name : "unknown",
    });
    throw error;
  }

  const [person] = await db.select({ email: user.email }).from(user).where(eq(user.id, userId));
  if (person) {
    sendEmail(
      exportReadyMessage({
        to: person.email,
        url: `${env.NEXT_PUBLIC_APP_URL}/settings/account`,
      }),
    );
  }
}

/** The key of an export the person may download now, counting the download. Anything else looks like it isn't there. */
export async function claimDownload(
  userId: string,
  exportId: string,
  request: { userAgent: string | null; ipAddress: string | null },
  now: Date = new Date(),
): Promise<{ key: string; readyAt: Date }> {
  const [row] = await db
    .update(dataExports)
    .set({ downloadCount: sql`${dataExports.downloadCount} + 1` })
    .where(
      and(
        eq(dataExports.id, exportId),
        eq(dataExports.userId, userId),
        eq(dataExports.status, "READY"),
        sql`${dataExports.expiresAt} > ${now.toISOString()}`,
      ),
    )
    .returning({ key: dataExports.objectKey, readyAt: dataExports.readyAt });
  if (!row?.key) throw new AppError("NOT_FOUND", "That export isn't available.");
  await recordSecurityEvent(userId, "EXPORT_DOWNLOADED", request);
  return { key: row.key, readyAt: row.readyAt ?? now };
}

/** Removes files past their day, and failed attempts. */
export async function pruneExports(now: Date = new Date()): Promise<number> {
  const rows = await db
    .select({ id: dataExports.id, key: dataExports.objectKey })
    .from(dataExports)
    .where(
      or(
        lt(dataExports.expiresAt, now),
        and(
          eq(dataExports.status, "FAILED"),
          lt(dataExports.requestedAt, new Date(now.getTime() - 24 * HOUR)),
        ),
      ),
    );
  const storage = getStorage();
  let removed = 0;
  for (const row of rows) {
    // The row stays until its file is gone, so a failed delete is tried again tomorrow.
    if (row.key) {
      if (!storage) continue;
      await storage.delete(row.key);
    }
    await db.delete(dataExports).where(eq(dataExports.id, row.id));
    removed += 1;
  }
  return removed;
}
