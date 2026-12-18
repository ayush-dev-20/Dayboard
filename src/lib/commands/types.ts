import type { LucideIcon } from "lucide-react";
import type { SingleKeyShortcutId } from "@/lib/shortcuts";

// The command registry's shapes (V3 feature 11 §2). Pure types: the registry and everything in this folder can be
// imported by the client and by unit tests. Nothing here touches the DOM, the network or a server.

export const COMMAND_GROUPS = ["context", "navigate", "create", "ai", "automate"] as const;
export type CommandGroup = (typeof COMMAND_GROUPS)[number];

export const GROUP_LABELS: Record<CommandGroup, string> = {
  context: "On this page",
  navigate: "Go to",
  create: "Create",
  ai: "AI",
  automate: "Automate",
};

/** What the page the person is on is. Taken from the URL; the page itself says what it can do (`PageCommandId`). */
export type RouteKind = "note" | "task" | "project" | "canvas" | "journal" | "other";

/**
 * The context commands a page can honour right now. A page mounts `usePageCommands` with the ones it supports, so a
 * viewer's read-only note never lists Share. The command only calls the page's handler; the server still checks access.
 */
export const PAGE_COMMAND_IDS = [
  "share",
  "share-project",
  "copy-link",
  "comments",
  "link-task",
  "link-note",
  "link-canvas",
  "archive",
  "summarize",
  "copy-note",
  "copy-note-markdown",
  "download-note-markdown",
  "export-note-pdf",
  "draw-with-ai",
  "export-canvas",
  "export-canvas-svg",
] as const;
export type PageCommandId = (typeof PAGE_COMMAND_IDS)[number];

/** Client functions the menu can run by name. A typed map in the client; nothing is ever built from a string. */
export const ACTION_IDS = [
  "capture",
  "voice",
  "ask",
  "new-canvas",
  "new-template",
  "new-automation",
] as const;
export type ActionId = (typeof ACTION_IDS)[number];

/** Searchable second steps that choose one thing and then run (§3). */
export const PICKER_IDS = [
  "template",
  "automation-run",
  "automation-enable",
  "automation-disable",
] as const;
export type PickerId = (typeof PICKER_IDS)[number];

/** One-line free-text second steps (§3): the text goes to the feature that owns it. */
export const INPUT_IDS = ["agent-goal", "diagram-prompt"] as const;
export type InputId = (typeof INPUT_IDS)[number];

export type CommandRun =
  | { type: "href"; href: string }
  | { type: "action"; id: ActionId }
  | { type: "pick"; picker: PickerId }
  | { type: "input"; input: InputId }
  /** A context command: the page's own handler runs it. */
  | { type: "page"; id: PageCommandId };

/** What decides whether a command is offered. Availability only, never authorization (§6). */
export type CommandContext = {
  aiEnabled: boolean;
  agentEnabled: boolean;
  voiceEnabled: boolean;
  /** `SHARING_ENABLED` on the server. */
  sharing: boolean;
  /** `MCP_ENABLED` on the server (Settings → Connections). */
  mcp: boolean;
  /** Google Calendar is configured on the server (Settings → Calendar). */
  calendar: boolean;
  pendingApprovals: number;
  route: RouteKind;
  /** The context commands the mounted page offers right now. */
  page: ReadonlySet<PageCommandId>;
};

export type Command = {
  /** Stable, kebab-case. Recents are stored by id, so renaming a title never changes it. */
  id: string;
  /** Plain text, shown as is. */
  title: string;
  /** Extra words that find it. */
  keywords?: readonly string[];
  group: CommandGroup;
  icon: LucideIcon;
  /** Display only: names an entry of `SINGLE_KEY_SHORTCUTS`, which `AppShortcuts` binds, so the two cannot disagree. */
  shortcut?: SingleKeyShortcutId;
  /** Pinned in the empty Search state under "Quick actions". */
  quick?: boolean;
  /** Free-text second steps and pickers show this as the step's title ("Choose a template"). */
  stepTitle?: string;
  /** A short note at the end of the row, such as a count. */
  hint?: (ctx: CommandContext) => string | null;
  /** Pure availability. A command that returns false is absent, never disabled-looking. */
  when?: (ctx: CommandContext) => boolean;
  run: CommandRun;
};
