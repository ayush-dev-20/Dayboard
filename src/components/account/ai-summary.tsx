import Link from "next/link";
import { SettingsRow } from "@/components/settings/settings-ui";
import type { AiSummary } from "@/modules/account/summary";

const FEATURES: Record<string, string> = {
  EXTRACT_TASKS: "Finding tasks",
  SUBTASKS: "Breaking tasks down",
  SUMMARIZE_NOTE: "Summaries",
  ACTION_ITEMS: "Action items",
  ASK: "Ask my workspace",
  DAILY: "Daily overview",
  OVERDUE_CLEANUP: "Overdue clean-up",
  TASK_ASSIST: "Task help",
  CLASSIFY_INBOX: "Sorting the inbox",
  GENERATE_CONTENT: "Writing",
  PLAN_DAY: "Planning the day",
  EDIT_SELECTION: "Editing text",
  ASSISTANT: "Assistant",
  ASK_SELECTION: "Questions about text",
  EMBED: "Search indexing",
  EMBED_QUERY: "Search by meaning",
  TRANSCRIBE: "Transcribing voice",
  VOICE_PARSE: "Voice capture",
  WEEKLY_REVIEW: "Weekly review",
  GENERATE_DIAGRAM: "Drawing diagrams",
  REFINE_DIAGRAM: "Changing diagrams",
  AGENT_RUN: "Agent runs",
  MEMORY_SUGGEST: "Memory suggestions",
};

const linkClass = "underline underline-offset-2 hover:opacity-80";

export function AiSummarySection({ summary }: { summary: AiSummary }) {
  return (
    <>
      <SettingsRow
        title="Used this month"
        description={
          summary.usage.length === 0
            ? "Nothing yet."
            : summary.usage
                .map((u) => `${FEATURES[u.feature] ?? u.feature}: ${u.requests}`)
                .join(" · ")
        }
      />
      <SettingsRow
        title="Agents"
        description={`Do this for me: ${summary.agentEnabled ? "on" : "off"}. Outside tools (MCP): ${summary.mcpEnabled ? "on" : "off"}.`}
      />
      <p className="mt-3 type-body-sm text-muted-foreground">
        Change these in{" "}
        <Link href="/settings/ai" className={linkClass}>
          AI settings
        </Link>
        . See what the assistant remembers in{" "}
        <Link href="/settings/memory" className={linkClass}>
          Memory
        </Link>
        .
      </p>
    </>
  );
}
