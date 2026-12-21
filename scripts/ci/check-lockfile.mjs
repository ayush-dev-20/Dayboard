// Lockfile hygiene (V3 feature 13 §8). `pnpm install --frozen-lockfile` already fails when package.json and the lockfile
// disagree; this guards the rest: one package manager, one lockfile, a pinned pnpm, and no dependency that points at a
// moving target.
import { existsSync, readFileSync } from "node:fs";

const problems = [];
for (const other of ["package-lock.json", "yarn.lock", "npm-shrinkwrap.json", "bun.lockb", "bun.lock"]) {
  if (existsSync(other)) problems.push(`${other} must not exist: this repo uses pnpm only`);
}
if (!existsSync("pnpm-lock.yaml")) problems.push("pnpm-lock.yaml is missing");

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
if (!/^pnpm@\d+\.\d+\.\d+$/.test(pkg.packageManager ?? "")) {
  problems.push('package.json "packageManager" must pin an exact pnpm version');
}
for (const section of ["dependencies", "devDependencies"]) {
  for (const [name, range] of Object.entries(pkg[section] ?? {})) {
    if (/^(latest|next|\*|x|)$/i.test(String(range)) || /^(git|github|https?):/i.test(String(range))) {
      problems.push(`${section}.${name} points at "${range}": pin a version`);
    }
  }
}

if (problems.length > 0) {
  console.error("lockfile check failed:");
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log("lockfile check: ok");
