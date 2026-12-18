import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { COMMANDS, availableCommands, commandById, inGroups } from "@/lib/commands/registry";
import { commandsFirst, matchCommands, parseCommandQuery } from "@/lib/commands/match";
import { cleanRecentCommands, MAX_RECENT_COMMANDS } from "@/lib/commands/recents";
import { routeKind } from "@/lib/commands/route";
import {
  ACTION_IDS,
  INPUT_IDS,
  PAGE_COMMAND_IDS,
  PICKER_IDS,
  type CommandContext,
} from "@/lib/commands/types";
import { NAV_ITEMS } from "@/components/layout/nav-items";
import { SINGLE_KEY_SHORTCUTS } from "@/lib/shortcuts";

const base: CommandContext = {
  aiEnabled: true,
  agentEnabled: true,
  voiceEnabled: true,
  sharing: true,
  mcp: true,
  calendar: true,
  pendingApprovals: 0,
  route: "other",
  page: new Set(),
};
const ctx = (over: Partial<CommandContext> = {}): CommandContext => ({ ...base, ...over });
const ids = (list: readonly { id: string }[]) => list.map((c) => c.id);

// Route patterns the app really has: one per page.tsx under src/app/(app).
function pageExists(href: string): boolean {
  const path = href.split("?")[0]!;
  const dir = join(process.cwd(), "src/app/(app)", path);
  return existsSync(join(dir, "page.tsx"));
}

describe("registry validity", () => {
  it("has unique, kebab-case ids", () => {
    const all = ids(COMMANDS);
    expect(new Set(all).size).toBe(all.length);
    for (const id of all) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it("gives every command a plain title and an icon", () => {
    for (const c of COMMANDS) {
      expect(typeof c.title).toBe("string");
      expect(c.title.trim()).toBe(c.title);
      expect(c.title.length).toBeGreaterThan(1);
      expect(c.title).not.toMatch(/[<>{}]/);
      expect(c.icon).toBeTruthy();
    }
  });

  it("points every href at a page that exists", () => {
    for (const c of COMMANDS) {
      if (c.run.type !== "href") continue;
      expect(pageExists(c.run.href), `${c.id} → ${c.run.href}`).toBe(true);
    }
  });

  it("names only known actions, pickers, inputs and page commands", () => {
    for (const c of COMMANDS) {
      if (c.run.type === "action") expect(ACTION_IDS).toContain(c.run.id);
      if (c.run.type === "pick") expect(PICKER_IDS).toContain(c.run.picker);
      if (c.run.type === "input") expect(INPUT_IDS).toContain(c.run.input);
      if (c.run.type === "page") expect(PAGE_COMMAND_IDS).toContain(c.run.id);
    }
  });

  it("gives a second step a title to announce", () => {
    for (const c of COMMANDS) {
      if (c.run.type === "pick" || c.run.type === "input") {
        expect(c.stepTitle, c.id).toBeTruthy();
      }
    }
  });

  it("covers every sidebar page", () => {
    const hrefs = COMMANDS.flatMap((c) => (c.run.type === "href" ? [c.run.href] : []));
    for (const item of NAV_ITEMS) expect(hrefs, item.href).toContain(item.href);
  });

  it("only displays shortcuts the app really binds", () => {
    for (const c of COMMANDS) {
      if (c.shortcut) expect(SINGLE_KEY_SHORTCUTS[c.shortcut], c.id).toBeTruthy();
    }
    // No two single-key shortcuts share a key combination.
    const seen = new Set<string>();
    for (const s of Object.values(SINGLE_KEY_SHORTCUTS)) {
      const key = `${s.shift ? "shift+" : ""}${s.key}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  it("keeps the ids older tests and recents rely on", () => {
    for (const id of [
      "new-task",
      "new-todo",
      "new-note",
      "new-project",
      "journal-today",
      "new-journal-entry",
    ]) {
      expect(commandById(id), id).toBeTruthy();
    }
  });
});

describe("availability (when)", () => {
  it("hides AI commands when AI is off", () => {
    const off = ids(availableCommands(ctx({ aiEnabled: false, agentEnabled: false })));
    for (const id of [
      "ask-workspace",
      "do-this-for-me",
      "open-assistant",
      "write-note-with-ai",
      "draw-diagram-with-ai",
      "go-assistant",
    ]) {
      expect(off, id).not.toContain(id);
    }
    expect(ids(availableCommands(ctx()))).toContain("ask-workspace");
  });

  it("hides Do this for me when agent runs are off", () => {
    const list = ids(availableCommands(ctx({ agentEnabled: false })));
    expect(list).not.toContain("do-this-for-me");
    expect(list).toContain("open-assistant");
  });

  it("hides Shared with me when sharing is off, and Connections when MCP is off", () => {
    const list = ids(availableCommands(ctx({ sharing: false, mcp: false })));
    expect(list).not.toContain("go-shared");
    expect(list).not.toContain("settings-connections");
    expect(ids(availableCommands(ctx()))).toContain("settings-connections");
  });

  it("hides the voice capture and calendar settings when they are not available", () => {
    const list = ids(availableCommands(ctx({ voiceEnabled: false, calendar: false })));
    expect(list).not.toContain("record-voice-capture");
    expect(list).not.toContain("settings-calendar");
  });

  it("shows a context command only while the page offers it", () => {
    expect(ids(availableCommands(ctx())).filter((id) => id.startsWith("page-"))).toEqual([]);
    const note = ids(
      availableCommands(
        ctx({ route: "note", page: new Set(["comments", "link-task", "copy-link"]) }),
      ),
    );
    expect(note).toContain("page-comments");
    expect(note).toContain("page-link-task");
    expect(note).not.toContain("page-share");
  });

  it("hides Summarize this note when AI is off even if the page offers it", () => {
    const page = new Set(["summarize"] as const);
    expect(ids(availableCommands(ctx({ page })))).toContain("summarize-note");
    expect(ids(availableCommands(ctx({ page, aiEnabled: false })))).not.toContain("summarize-note");
  });

  it("lists context first, then the rest in display order", () => {
    const groups = inGroups(availableCommands(ctx({ page: new Set(["comments"]) }))).map(
      (g) => g.group,
    );
    expect(groups[0]).toBe("context");
    expect(groups).toEqual(
      [...groups].sort(
        (a, b) =>
          ["context", "navigate", "create", "ai", "automate"].indexOf(a) -
          ["context", "navigate", "create", "ai", "automate"].indexOf(b),
      ),
    );
  });

  it("shows the waiting approvals as a hint", () => {
    const approvals = commandById("review-approvals")!;
    expect(approvals.hint!(ctx({ pendingApprovals: 3 }))).toBe("3 waiting");
    expect(approvals.hint!(ctx())).toBeNull();
  });
});

describe("matching", () => {
  const all = availableCommands(ctx());

  it("treats a leading > as commands only", () => {
    expect(parseCommandQuery(">journal")).toEqual({ commandsOnly: true, text: "journal" });
    expect(parseCommandQuery("  >  New  Note ")).toEqual({ commandsOnly: true, text: "new note" });
    expect(parseCommandQuery("journal")).toEqual({ commandsOnly: false, text: "journal" });
    expect(parseCommandQuery(">")).toEqual({ commandsOnly: true, text: "" });
  });

  it("ranks a title that starts with the text first", () => {
    const found = matchCommands(all, "journal");
    expect(found.length).toBeGreaterThan(1);
    expect(found[0]!.title.toLowerCase().startsWith("journal")).toBe(true);
  });

  it("finds a command by a keyword and by every typed word", () => {
    expect(ids(matchCommands(all, "diary"))).toContain("go-journal");
    expect(ids(matchCommands(all, "turn automation"))).toContain("turn-automation-on");
    expect(matchCommands(all, "zzzzqq")).toEqual([]);
    expect(matchCommands(all, "")).toEqual([]);
  });

  it("puts commands before hits only for a short query that closely matches a title", () => {
    expect(commandsFirst(all, "journal")).toBe(true);
    expect(commandsFirst(all, "quarterly planning notes for the offsite")).toBe(false);
    expect(commandsFirst(all, "diary")).toBe(false);
  });
});

describe("recents", () => {
  const known = (id: string) => commandById(id) !== undefined;

  it("drops unknown ids, repeats and non-strings, and keeps five", () => {
    const cleaned = cleanRecentCommands(
      [
        "new-task",
        "gone-command",
        "new-task",
        7,
        "new-note",
        "go-today",
        "go-inbox",
        "go-notes",
        "go-trash",
      ],
      known,
    );
    expect(cleaned).toEqual(["new-task", "new-note", "go-today", "go-inbox", "go-notes"]);
    expect(cleaned).toHaveLength(MAX_RECENT_COMMANDS);
  });

  it("returns nothing for a value that is not a list", () => {
    expect(cleanRecentCommands(null, known)).toEqual([]);
    expect(cleanRecentCommands({ a: 1 }, known)).toEqual([]);
  });
});

describe("routeKind", () => {
  it("names the page kind from the path", () => {
    expect(routeKind("/notes/abc")).toBe("note");
    expect(routeKind("/notes/new")).toBe("other");
    expect(routeKind("/journal/2026-12-01")).toBe("journal");
    expect(routeKind("/journal/today")).toBe("journal");
    expect(routeKind("/tasks/abc")).toBe("task");
    expect(routeKind("/projects/abc")).toBe("project");
    expect(routeKind("/canvases/abc")).toBe("canvas");
    expect(routeKind("/tasks")).toBe("other");
  });
});
