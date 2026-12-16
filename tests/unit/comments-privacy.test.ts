import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { getTableColumns } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { notifications } from "@/db/schema";

// V3 feature 06 §7: the AI does not read comments, and a notification holds no text.

const ROOT = path.resolve(__dirname, "../..");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : /\.(ts|tsx)$/.test(full) ? [full] : [];
  });
}

describe("comments and the AI", () => {
  const dirs = [
    "src/lib/ai",
    "src/lib/assistant",
    "src/app/api/ai",
    "src/actions/assistant.ts",
    "src/db/mutations/assistant.ts",
  ];
  const files = dirs.flatMap((d) => {
    const full = path.join(ROOT, d);
    try {
      return statSync(full).isDirectory() ? walk(full) : [full];
    } catch {
      return [];
    }
  });

  it("finds the AI and assistant sources", () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it("no AI or assistant code reads the comment tables", () => {
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/\b(commentThreads|comment_threads)\b/);
      expect(source, file).not.toMatch(/from\(comments\)|\bcomments\.body\b/);
    }
  });
});

describe("a notification", () => {
  it("holds ids and times, never text or a title", () => {
    expect(Object.keys(getTableColumns(notifications)).sort()).toEqual(
      [
        "actorId",
        "commentId",
        "createdAt",
        "emailedAt",
        "id",
        "kind",
        "readAt",
        "resourceId",
        "resourceType",
        "threadId",
        "userId",
      ].sort(),
    );
  });
});
