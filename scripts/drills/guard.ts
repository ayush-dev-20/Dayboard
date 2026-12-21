// Every drill that writes to a database starts here. A drill creates and deletes its own rows, so it must never be pointed
// at a database by accident: it does NOT read .env.local, it needs DATABASE_URL in the environment, and it refuses a host
// that is not this machine unless DRILL_ALLOW_REMOTE=1 (staging). Production data must never be a drill's target.
export function requireDrillDatabase(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error(
      "drill: set DATABASE_URL (a local or staging database). It does not read .env.local on purpose.",
    );
    process.exit(2);
  }
  const host = new URL(url).hostname;
  const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host);
  if (!local && process.env.DRILL_ALLOW_REMOTE !== "1") {
    console.error(
      `drill: ${host} is not this machine. Set DRILL_ALLOW_REMOTE=1 only for a staging database, never production.`,
    );
    process.exit(2);
  }
  return url;
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)]!;
}
