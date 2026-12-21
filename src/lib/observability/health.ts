import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { sql as drizzleSql } from "drizzle-orm";
import { db } from "@/db/client";
import { env } from "@/lib/env";
import { workerStatus } from "@/lib/jobs/maintenance";
import { getStorage } from "@/lib/storage";

// Readiness (V3 feature 13 §3): can this instance take traffic? Names and booleans only, nothing else. Caddy and Compose
// use it to decide a rollout worked; liveness (`/api/health`) stays the cheap "the process is up".

export type Readiness = { ok: boolean; checks: Record<string, boolean> };

const TIMEOUT_MS = 2000;

function within<T>(work: Promise<T>): Promise<T> {
  return Promise.race([
    work,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), TIMEOUT_MS)),
  ]);
}

async function passes(work: () => Promise<boolean | void>): Promise<boolean> {
  try {
    return (await within(work())) !== false;
  } catch {
    return false;
  }
}

/**
 * How many migrations this build expects: the entries in the journal that ships with the image. Null when the file is not
 * there (a host that did not bundle it), in which case the check is left out rather than guessed.
 */
export async function expectedMigrations(root = process.cwd()): Promise<number | null> {
  try {
    const raw = await readFile(path.join(root, "drizzle/migrations/meta/_journal.json"), "utf8");
    const journal = JSON.parse(raw) as { entries?: unknown[] };
    return Array.isArray(journal.entries) ? journal.entries.length : null;
  } catch {
    return null;
  }
}

/**
 * Ready means the database has AT LEAST the migrations this build expects. A newer database under an older image is
 * ready (migrations only add, so an image-only rollback keeps working); an older database is not.
 */
export function migrationsReady(applied: number, expected: number): boolean {
  return applied >= expected;
}

export async function checkReadiness(): Promise<Readiness> {
  const checks: Record<string, boolean> = {};

  checks.database = await passes(async () => {
    await db.execute(drizzleSql`select 1`);
  });

  const expected = await expectedMigrations();
  if (expected !== null) {
    checks.migrations =
      checks.database &&
      (await passes(async () => {
        const rows = (await db.execute(
          drizzleSql`select count(*)::int as n from drizzle.__drizzle_migrations`,
        )) as unknown as { n: number }[];
        return migrationsReady(Number(rows[0]?.n ?? 0), expected);
      }));
  }

  // A worker only counts where the deployment really runs one (Compose). Tick-mode hosts have none, by design.
  if (env.workerRequired) {
    checks.worker = checks.database && (await passes(async () => (await workerStatus()) === "ok"));
  }

  if (env.collabEnabled) {
    checks.collab = await passes(async () => {
      const response = await fetch(`${env.collabInternalUrl}/health`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return response.ok;
    });
  }

  const storage = getStorage();
  if (storage) {
    checks.storage = await passes(async () => {
      // A key that does not exist answers null; only a real failure throws.
      await storage.head("health/probe");
    });
  }

  return { ok: Object.values(checks).every(Boolean), checks };
}
