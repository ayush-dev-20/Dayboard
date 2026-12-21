// The alert rules and dashboards are files nobody runs in CI, so this test keeps them honest (V3 feature 13 §4):
// every metric they name exists in the code, and every alert links to a section that exists in the runbook.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory()
      ? sourceFiles(full)
      : /\.(ts|tsx)$/.test(name)
        ? [full]
        : [];
  });
}
const code = sourceFiles("src")
  .map((f) => readFileSync(f, "utf8"))
  .join("\n");
// Written by the backup script, not by the app.
const EXTERNAL = new Set(["dayboard_backup_last_success_timestamp_seconds"]);

function metricNames(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(/\bdayboard_[a-z0-9_]+/g)) {
    // `_bucket`, `_sum` and `_count` are the histogram's series; the metric is the name without them.
    found.add(m[0].replace(/_(bucket|sum|count)$/, ""));
  }
  return [...found];
}

function anchors(markdown: string): Set<string> {
  return new Set(
    [...markdown.matchAll(/^#{1,4} (.+)$/gm)].map((m) =>
      m[1]!
        .toLowerCase()
        .replace(/[^a-z0-9 -]/g, "")
        .trim()
        .replace(/ /g, "-"),
    ),
  );
}

describe("observability files", () => {
  const files = [
    "docs/observability/alerts.yml",
    "docs/observability/dashboard-infrastructure.json",
    "docs/observability/dashboard-product.json",
  ];

  for (const file of files) {
    it(`${file} only names metrics that exist`, () => {
      const names = metricNames(read(file)).filter((n) => !EXTERNAL.has(n));
      expect(names.length).toBeGreaterThan(0);
      const missing = names.filter((n) => !code.includes(`"${n}"`));
      expect(missing).toEqual([]);
    });
  }

  it("the backup metric is written by the backup script", () => {
    expect(read("deploy/backup/backup.sh")).toContain(
      "dayboard_backup_last_success_timestamp_seconds",
    );
  });

  it("every alert has a runbook link that points at a real section", () => {
    const yml = read("docs/observability/alerts.yml");
    const alerts = [...yml.matchAll(/- alert: (\w+)/g)].map((m) => m[1]!);
    const urls = [...yml.matchAll(/runbook_url: (\S+)/g)].map((m) => m[1]!);
    expect(alerts.length).toBeGreaterThanOrEqual(9);
    expect(urls).toHaveLength(alerts.length);
    const have = anchors(read("docs/runbook.md"));
    for (const url of urls) {
      const [path, anchor] = url.split("#");
      expect(path).toBe("docs/runbook.md");
      expect(have.has(anchor!), `runbook has no section for #${anchor}`).toBe(true);
    }
  });

  it("the dashboards are valid Grafana JSON with panels", () => {
    for (const file of files.slice(1)) {
      const dash = JSON.parse(read(file));
      expect(dash.uid).toBeTruthy();
      expect(dash.panels.length).toBeGreaterThan(5);
    }
  });
});
