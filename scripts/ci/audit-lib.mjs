// The decision part of the dependency audit gate (V3 feature 13 §8), kept pure so it is tested without running pnpm.
//
// The gate fails on any HIGH or CRITICAL advisory unless it is on the allow-list, and the allow-list is not a place to
// forget things: every entry names a reason and an expiry date, and an expired entry fails the build again. An entry that
// no longer matches any advisory is reported so it can be deleted.

export const BLOCKING = new Set(["high", "critical"]);

/**
 * @param {Record<string, { severity: string, module_name: string, github_advisory_id?: string, title?: string }>} advisories
 *   `advisories` from `pnpm audit --json`
 * @param {{ id: string, reason: string, expires: string }[]} allowlist
 * @param {Date} now
 */
export function evaluateAudit(advisories, allowlist, now = new Date()) {
  const problems = [];
  const allowed = [];
  const byId = new Map();

  for (const entry of allowlist) {
    if (!entry.id || !entry.reason || !entry.expires) {
      problems.push(`allow-list entry ${JSON.stringify(entry.id ?? "?")} needs an id, a reason and an expiry date`);
      continue;
    }
    const expires = new Date(`${entry.expires}T23:59:59Z`);
    if (Number.isNaN(expires.getTime())) {
      problems.push(`allow-list entry ${entry.id}: "${entry.expires}" is not a date (use YYYY-MM-DD)`);
      continue;
    }
    byId.set(entry.id, { ...entry, expired: expires < now });
  }

  const seen = new Set();
  for (const advisory of Object.values(advisories ?? {})) {
    if (!BLOCKING.has(advisory.severity)) continue;
    const id = advisory.github_advisory_id ?? `${advisory.module_name}:${advisory.title}`;
    seen.add(id);
    const entry = byId.get(id);
    if (!entry) {
      problems.push(`${advisory.severity} ${advisory.module_name} ${id}: ${advisory.title ?? ""}`.trim());
    } else if (entry.expired) {
      problems.push(`${id} (${advisory.module_name}) is allow-listed but the entry expired on ${entry.expires}`);
    } else {
      allowed.push(id);
    }
  }

  const stale = [...byId.keys()].filter((id) => !seen.has(id));
  return { ok: problems.length === 0, problems, allowed, stale };
}
