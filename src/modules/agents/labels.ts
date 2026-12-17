// Plain words for a step, built from the counts a step stores (V3 feature 09 §6). Safe to import from the browser: no secrets,
// no database. A step holds numbers and kinds, never a title, so this is all the timeline needs to say what happened.

export type StepSummary = {
  /** How many items a read tool returned. */
  found?: number;
  /** Items by type ("note", "task", "project", "journal"). */
  kinds?: Record<string, number>;
  /** Items looked at, for the expandable list: loaded fresh with access checks when shown. */
  refs?: { type: string; id: string; label?: string }[];
  /** Operations a stage tool added. */
  operations?: number;
  /** Operations by kind, for a stage or apply step. */
  tools?: Record<string, number>;
  applied?: number;
  failed?: number;
  /** "truncated" when a limit cut the result short. */
  limit?: string;
  /** For the calendar: whether event titles were hidden. */
  titlesHidden?: boolean;
  /** A short fixed phrase from a closed list. */
  note?: string;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function kindsText(kinds: Record<string, number> | undefined, fallback: number): string {
  const parts: string[] = [];
  const names: Record<string, [string, string]> = {
    note: ["note", "notes"],
    task: ["task", "tasks"],
    project: ["project", "projects"],
    journal: ["journal entry", "journal entries"],
    event: ["event", "events"],
  };
  for (const [kind, n] of Object.entries(kinds ?? {})) {
    const [one, many] = names[kind] ?? [kind, `${kind}s`];
    if (n > 0) parts.push(plural(n, one, many));
  }
  return parts.length ? parts.join(" and ") : plural(fallback, "item");
}

const OPERATION_WORDS: Record<string, [string, string]> = {
  createNote: ["note", "notes"],
  createTask: ["task", "tasks"],
  updateTask: ["task change", "task changes"],
  linkNoteToTask: ["note link", "note links"],
  archiveItem: ["archive", "archives"],
  createComment: ["comment", "comments"],
};

export function operationsText(tools: Record<string, number> | undefined): string {
  const parts = Object.entries(tools ?? {}).map(([tool, n]) => {
    const [one, many] = OPERATION_WORDS[tool] ?? [tool, `${tool}s`];
    return plural(n, one, many);
  });
  return parts.join(", ") || "changes";
}

/** One line for the timeline. `status` FAILED always says so, in words. */
export function stepLabel(step: {
  kind: string;
  toolName: string | null;
  status: string;
  summary: StepSummary;
}): string {
  const s = step.summary;
  if (step.status === "FAILED") return "That step didn’t work";
  if (step.status === "SKIPPED") return "Skipped a step";
  switch (step.kind) {
    case "STAGE":
      return `Drafted ${operationsText(s.tools)} for you to review`;
    case "APPLY":
      return s.failed
        ? `Applied ${plural(s.applied ?? 0, "change")}, ${s.failed} couldn’t be applied`
        : `Applied ${plural(s.applied ?? 0, "change")}`;
    case "NOTE":
      return s.note === "limit" ? "Stopped at the limit for one run" : "Wrote the answer";
    default:
      break;
  }
  switch (step.toolName) {
    case "searchWorkspace":
      return `Found ${kindsText(s.kinds, s.found ?? 0)} that match`;
    case "findRelated":
      return `Found ${kindsText(s.kinds, s.found ?? 0)} related`;
    case "getItem":
      return s.found ? "Read an item" : "That item wasn’t available";
    case "listTasks":
      return `Found ${plural(s.found ?? 0, "task")}`;
    case "listJournalEntries":
      return `Looked at ${plural(s.found ?? 0, "journal entry", "journal entries")}`;
    case "getMemories":
      return `Used ${plural(s.found ?? 0, "memory", "memories")}`;
    case "getCalendar":
      return s.titlesHidden
        ? `Checked your calendar: ${plural(s.found ?? 0, "busy time")}`
        : `Checked your calendar: ${plural(s.found ?? 0, "event")}`;
    case "getRunStatus":
      return "Checked on a plan";
    default:
      return "Worked on it";
  }
}

/** What a step in progress says. */
export function stepProgressLabel(toolName: string | null, kind: string): string {
  if (kind === "STAGE") return "Drafting changes";
  switch (toolName) {
    case "searchWorkspace":
      return "Searching your workspace";
    case "getItem":
      return "Reading an item";
    case "listTasks":
      return "Looking at your tasks";
    case "findRelated":
      return "Finding related items";
    case "listJournalEntries":
      return "Reading your journal";
    case "getCalendar":
      return "Checking your calendar";
    case "getMemories":
      return "Reading your memories";
    default:
      return "Working";
  }
}

export const RUN_STATUS_TEXT: Record<string, string> = {
  PLANNING: "Starting",
  RUNNING: "Working",
  WAITING_APPROVAL: "Waiting for your approval",
  COMPLETED: "Done",
  FAILED: "Didn’t finish",
  CANCELLED: "Stopped",
};

export const PLAN_STATUS_TEXT: Record<string, string> = {
  PENDING: "Waiting for your approval",
  APPLYING: "Applying",
  APPLIED: "Applied",
  REJECTED: "Rejected",
  CANCELLED: "Stopped",
  EXPIRED: "Expired",
  FAILED: "Couldn’t be applied",
};

/** Messages for the codes a run can end with (no private text). */
export const RUN_ERROR_TEXT: Record<string, string> = {
  AI_PROVIDER_ERROR: "The AI service didn’t answer. You can start it again.",
  AI_DISABLED: "AI is turned off.",
  TIMEOUT: "It took longer than three minutes, so it stopped. Nothing was changed.",
  INTERNAL_ERROR: "Something went wrong. Nothing was changed.",
  SCOPE_GONE: "One of the items you picked is no longer available.",
};
