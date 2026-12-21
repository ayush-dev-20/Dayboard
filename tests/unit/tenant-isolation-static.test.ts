import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "@/db/schema";

// V3 feature 13 §9, tenant isolation: two static checks over the source. They do not prove isolation (the ACL matrix and the
// cross-person tests do that); they stop it eroding quietly.
//
// 1. EVERY ROUTE HANDLER names how it knows who is calling, or is on a short list of public ones with a reason.
// 2. EVERY QUERY ON A PERSON'S TABLE either filters by its owner in the same statement, or already existed when this check
//    was written. The second group is a RATCHET: a file may not gain a statement without an owner filter unless someone
//    raises its number in `owner-scope-baseline.json` on purpose, which a reviewer will see. Most of the baseline is
//    legitimate (a lookup by primary key after access was resolved, a system job); the point is that no new one slips in.

const ROOT = path.resolve(import.meta.dirname, "../..");

function walk(dir: string, accept: (file: string) => boolean, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, accept, out);
    else if (accept(full)) out.push(full);
  }
  return out;
}

describe("route handlers", () => {
  // Public on purpose. Each says why it needs no signed-in person.
  const PUBLIC: Record<string, string> = {
    "src/app/api/auth/[...all]/route.ts":
      "Better Auth: sign-in, sign-up and callbacks check their own inputs and rate limits",
    "src/app/api/health/route.ts": "liveness: one SELECT 1, no data",
    "src/app/api/health/ready/route.ts": "readiness: check names and booleans only",
    "src/app/icons/96/route.tsx": "static app icon",
    "src/app/icons/192/route.tsx": "static app icon",
    "src/app/icons/512/route.tsx": "static app icon",
    "src/app/icons/maskable/route.tsx": "static app icon",
  };
  // Calls that mean "this route knows who is asking": a session, an AI gate (which opens with a session), a shared
  // secret, a personal access token, or a signed one-use token.
  const GUARDS =
    /requireUser\(|openGate\(|authorize\(|matchesSecret\(|authenticate\(|verifyToken\(/;

  const routes = walk(path.join(ROOT, "src/app"), (f) => /\/route\.tsx?$/.test(f)).map((f) =>
    path.relative(ROOT, f),
  );

  it("finds the routes (a broken scan must not pass)", () => {
    expect(routes.length).toBeGreaterThan(50);
  });

  it.each(routes)("%s names how it knows the caller", (file) => {
    const source = readFileSync(path.join(ROOT, file), "utf8");
    if (PUBLIC[file]) return;
    expect(source, `${file} has no guard and is not on the public list`).toMatch(GUARDS);
  });

  it.each(routes)("%s never takes a person's id from the request", (file) => {
    const source = readFileSync(path.join(ROOT, file), "utf8");
    expect(source).not.toMatch(/searchParams\.get\(["']user_?[iI]d["']\)/);
    expect(source).not.toMatch(/headers\.get\(["']x-user-id["']\)/i);
  });

  it("keeps the public list honest: every entry still exists", () => {
    for (const file of Object.keys(PUBLIC)) expect(routes).toContain(file);
  });
});

describe("queries on a person's tables", () => {
  const BASELINE_FILE = path.join(import.meta.dirname, "owner-scope-baseline.json");

  const owned = new Set<string>();
  for (const [exportName, value] of Object.entries(schema)) {
    if (!is(value, PgTable)) continue;
    const columns = Object.keys(getTableColumns(value));
    if (columns.includes("userId") || columns.includes("ownerId")) owned.add(exportName);
    void getTableName(value);
  }

  /** For each file: how many `from/update/delete` statements on an owned table have no owner filter in the same statement. */
  function unscoped(): Record<string, number> {
    const files = walk(
      path.join(ROOT, "src"),
      (f) => /\.tsx?$/.test(f) && !f.includes(`${path.sep}db${path.sep}schema${path.sep}`),
    );
    const counts: Record<string, number> = {};
    const call = /\.(from|update|delete)\(\s*(\w+)\s*\)/g;
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      let n = 0;
      for (const m of source.matchAll(call)) {
        if (!owned.has(m[2]!)) continue;
        const rest = source.slice(m.index! + m[0].length, m.index! + m[0].length + 700);
        const end = rest.search(/;\n/);
        const statement = end >= 0 ? rest.slice(0, end) : rest;
        if (!/(userId|ownerId|user_id|owner_id)/.test(statement)) n += 1;
      }
      if (n > 0) counts[path.relative(ROOT, file)] = n;
    }
    return counts;
  }

  it("finds the person-owned tables (a broken scan must not pass)", () => {
    expect(owned.size).toBeGreaterThan(40);
    expect(owned.has("tasks")).toBe(true);
    expect(owned.has("notes")).toBe(true);
  });

  it("has no file with more statements lacking an owner filter than the baseline allows", () => {
    const now = unscoped();
    if (process.env.UPDATE_OWNER_SCOPE_BASELINE === "1") {
      writeFileSync(BASELINE_FILE, `${JSON.stringify(now, null, 2)}\n`);
      return;
    }
    const baseline = JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Record<string, number>;
    const worse = Object.entries(now)
      .filter(([file, n]) => n > (baseline[file] ?? 0))
      .map(
        ([file, n]) =>
          `${file}: ${n} statements without an owner filter, baseline ${baseline[file] ?? 0}`,
      );
    expect(
      worse,
      "A query on a person's table has no owner filter. Add one (`eq(table.userId, userId)`), or, if the lookup is by " +
        "primary key after access was already resolved, raise the number in tests/unit/owner-scope-baseline.json and say why in the review.",
    ).toEqual([]);
  });
});
