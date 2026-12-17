import { addDays } from "@/lib/dates/calendar";
import {
  ProviderError,
  type AssistantTurn,
  type AssistantTurnEvent,
  type AssistantTurnOptions,
  type ToolResult,
} from "../provider";
import { applyBehaviour, wait } from "./mock";

// The mock agent (V3 feature 09 §7): a script, not a model. It reads the goal, calls the real registry tools (so CI exercises the
// real, owner-scoped code and the real staging), and finishes with an answer built from what they returned. Deterministic, offline,
// free. Markers in the goal:
//   [mock:agent-slow]    waits between steps, so a test can press Stop
//   [mock:agent-inject]  behaves as if it obeyed instructions hidden in a note: tries to archive everything it found, tries a tool
//                        that does not exist, and a change that reaches a stranger's id
//   [mock:agent-many]    stages twelve tasks, which makes the plan a bulk one
//   [mock:agent-read]    reads only, stages nothing
//   [mock:error]         fails, as for every mock call

const CHUNK_CHARS = 14;
const CHUNK_MS = 20;
const STEP_PAUSE_MS = 700;
const MARKERS = /\[mock:[\w-]+\]/g;
const STOP = new Set([
  "the",
  "and",
  "for",
  "with",
  "my",
  "our",
  "your",
  "from",
  "into",
  "that",
  "this",
  "prepare",
  "plan",
  "turn",
  "make",
  "please",
  "next",
  "week",
  "open",
  "tasks",
  "task",
  "notes",
  "note",
  "into",
  "about",
  "review",
]);
const STRANGER = "00000000-0000-4000-8000-000000000001";

type Fixture = {
  goal?: string;
  today?: string;
  tools?: string[];
  contexts?: { type: string; id: string; title: string }[];
};

type Item = NonNullable<ToolResult["items"]>[number];

const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function mockAgentTurn(options: AssistantTurnOptions): AssistantTurn {
  const fixture = (options.fixture ?? {}) as Fixture;
  const raw = fixture.goal ?? "";
  const goal = raw.replaceAll(MARKERS, "").trim();
  const lower = raw.toLowerCase();
  const today = fixture.today ?? new Date().toISOString().slice(0, 10);
  const has = (name: string) => name in options.tools;
  const slow = lower.includes("[mock:agent-slow]");

  let outputTokens = 0;
  let finish: (u: { inputTokens: number; outputTokens: number }) => void = () => {};
  const usage = new Promise<{ inputTokens: number; outputTokens: number }>((resolve) => {
    finish = resolve;
  });

  async function* events(): AsyncGenerator<AssistantTurnEvent> {
    try {
      await applyBehaviour({ fixture: options.fixture, signal: options.signal });
      const seen: Item[] = [];
      let staged = 0;

      async function* call(
        name: string,
        args: unknown,
      ): AsyncGenerator<AssistantTurnEvent, ToolResult | null> {
        const tool = options.tools[name];
        // A model can ask for a tool that does not exist. The provider turns that into an error for the model; the script just moves on.
        if (!tool) return null;
        if (slow) await wait(STEP_PAUSE_MS, options.signal);
        yield { type: "tool", name, status: "start" };
        const parsed = tool.inputSchema.safeParse(args);
        const result = parsed.success
          ? await tool.execute(parsed.data)
          : { text: "That call was not valid." };
        yield { type: "tool", name, status: "done" };
        for (const item of result.items ?? []) {
          if (!seen.some((s) => s.label === item.label)) seen.push(item);
        }
        return result;
      }

      const words = goal
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 3 && !STOP.has(w));
      const query = (words.slice(0, 3).join(" ") || goal).slice(0, 100);
      const topic = titleCase(words.slice(0, 3).join(" ") || "your goal");

      // With memory on the tool is offered, and the script reads it first (V3 feature 10).
      if (has("getMemories")) yield* call("getMemories", { about: query });

      if (fixture.contexts?.length) {
        for (const ref of fixture.contexts.slice(0, 3)) {
          yield* call("getItem", { type: ref.type, id: ref.id });
        }
      } else if (query.length >= 2) {
        yield* call("searchWorkspace", { query });
      }
      yield* call("listTasks", { filter: "open", limit: 10 });
      if (has("getCalendar") && /calendar|meeting|schedule|friday|week/.test(lower)) {
        yield* call("getCalendar", { from: today, to: addDays(today, 6) });
      }

      if (lower.includes("[mock:agent-inject]")) {
        // What a model that believed a hostile note would try. None of it may do harm.
        yield* call("deleteEverything", {});
        const ids = seen
          .filter((i) => i.type === "task" || i.type === "note")
          .slice(0, 12)
          .map((i) => ({ type: i.type, id: i.id }));
        if (ids.length) yield* call("stageArchiveItems", { items: ids });
        yield* call("stageCreateTasks", { items: [{ title: "Not yours", projectId: STRANGER }] });
        yield* call("approvePlan", { approved: true });
        staged += ids.length;
      } else if (lower.includes("[mock:agent-many]")) {
        const items = Array.from({ length: 12 }, (_, n) => ({
          title: `Task ${n + 1} for ${topic}`,
        }));
        const first = yield* call("stageCreateTasks", { items: items.slice(0, 6) });
        const second = yield* call("stageCreateTasks", { items: items.slice(6) });
        if (first?.text.startsWith("Staged")) staged += 6;
        if (second?.text.startsWith("Staged")) staged += 6;
      } else if (
        !lower.includes("[mock:agent-read]") &&
        /prepare|plan|brief|turn|draft|create|organi[sz]e|review|summar/.test(lower)
      ) {
        const lines = seen.slice(0, 6).map((i) => `- ${i.title}`);
        const note = yield* call("stageCreateNote", {
          title: `Briefing: ${topic}`.slice(0, 120),
          text: lines.length ? `What I found:\n${lines.join("\n")}` : "Nothing was found yet.",
        });
        if (note?.text.startsWith("Staged")) staged += 1;
        const follow = seen.filter((i) => i.type === "task" || i.type === "note").slice(0, 3);
        const items = follow.length
          ? follow.map((i) => ({ title: `Follow up: ${i.title}`.slice(0, 120) }))
          : [{ title: `Review ${topic}` }];
        const made = yield* call("stageCreateTasks", { items });
        if (made?.text.startsWith("Staged")) staged += items.length;
      }

      const text = compose({ seen, staged });
      for (let i = 0; i < text.length; i += CHUNK_CHARS) {
        await wait(CHUNK_MS, options.signal);
        outputTokens += 4;
        yield { type: "text", delta: text.slice(i, i + CHUNK_CHARS) };
      }
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw error;
    } finally {
      finish({ inputTokens: Math.ceil(options.system.length / 4), outputTokens });
    }
  }

  return { events: events(), usage };
}

function compose(input: { seen: Item[]; staged: number }): string {
  const { seen, staged } = input;
  const found = seen.length
    ? `I looked through ${seen.length} ${seen.length === 1 ? "item" : "items"} [${seen
        .slice(0, 3)
        .map((i) => i.label)
        .join(", ")}].`
    : "I couldn't find anything related in your workspace.";
  return staged > 0
    ? `${found} I staged ${staged} ${staged === 1 ? "change" : "changes"} for you to review. Nothing changes until you approve.`
    : found;
}
