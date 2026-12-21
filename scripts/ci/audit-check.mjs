// `pnpm audit` for high and critical advisories, with a dated allow-list (V3 feature 13 §8).
// Exits 1 when a blocking advisory is not allowed. Run in CI and by hand: node scripts/ci/audit-check.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { evaluateAudit } from "./audit-lib.mjs";

const ALLOWLIST = new URL("../../.github/audit-allowlist.json", import.meta.url);

let raw;
try {
  raw = execFileSync("pnpm", ["audit", "--json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
} catch (error) {
  // `pnpm audit` exits non-zero whenever it finds anything at all; the JSON is still on stdout.
  raw = error.stdout?.toString() ?? "";
  if (!raw.trim().startsWith("{")) {
    console.error("audit: could not read pnpm's answer (is the registry reachable?)");
    console.error(String(error.stderr ?? error.message).slice(0, 500));
    process.exit(2);
  }
}

const report = JSON.parse(raw);
const allowlist = JSON.parse(readFileSync(ALLOWLIST, "utf8"));
const result = evaluateAudit(report.advisories, allowlist);
const counts = report.metadata?.vulnerabilities ?? {};

console.log(`audit: ${JSON.stringify(counts)}`);
for (const id of result.allowed) console.log(`audit: allowed ${id} (see .github/audit-allowlist.json)`);
for (const id of result.stale) console.log(`audit: allow-list entry ${id} matches nothing now; delete it`);
if (!result.ok) {
  console.error("audit: blocking advisories:");
  for (const problem of result.problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log("audit: ok");
