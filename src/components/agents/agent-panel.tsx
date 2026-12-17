"use client";

import { FileText, Folder, ListChecks, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AddItem } from "@/components/assistant/add-item";
import { Button } from "@/components/ui/button";
import type { ContextChip } from "@/lib/ai/assistant-types";
import { GOAL_MAX, MAX_SCOPE } from "@/lib/validations/agents";
import { RUN_STATUS_TEXT } from "@/modules/agents/labels";
import type { RunSnapshot, RunView as RunRow } from "@/modules/agents/queries";
import { RunView } from "./run-view";

const ICON = { note: FileText, task: ListChecks, project: Folder } as const;
const EXAMPLES = [
  "Prepare my Friday client meeting",
  "Turn my open tasks for OZZI into a plan for next week",
];

/**
 * "Do this for me" (V3 feature 09 §6): a goal, optional items to stay inside, **Start**, the run being watched, and the history.
 * The run is addressed in the URL (`?mode=run&run=…`) so it survives a reload and a notification can open it.
 */
export function AgentPanel({
  runs,
  runId,
  initial,
  prefill,
}: {
  runs: RunRow[];
  runId: string | null;
  initial: RunSnapshot | null;
  prefill: string;
}) {
  const router = useRouter();
  const [goal, setGoal] = useState(prefill);
  const [scope, setScope] = useState<ContextChip[]>([]);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setStarting(true);
    setError(null);
    try {
      const res = await fetch("/api/agent/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          goal: goal.trim(),
          ...(scope.length ? { scope: scope.map((c) => ({ type: c.type, id: c.id })) } : {}),
        }),
      });
      const body = (await res.json()) as { data?: { id: string }; error?: { message: string } };
      if (!res.ok || !body.data) {
        setError(body.error?.message ?? "Couldn’t start that. Try again.");
        return;
      }
      setGoal("");
      setScope([]);
      router.push(`/assistant?mode=run&run=${body.data.id}`);
      router.refresh();
    } catch {
      setError("You seem to be offline. Try again when you’re back.");
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="grid gap-8 md:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="flex min-w-0 flex-col gap-6">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (goal.trim()) void start();
          }}
          className="flex flex-col gap-3"
          aria-label="Start a run"
        >
          <label htmlFor="agent-goal" className="type-label-lg">
            What should it do?
          </label>
          <textarea
            id="agent-goal"
            value={goal}
            rows={3}
            maxLength={GOAL_MAX}
            onChange={(event) => setGoal(event.target.value)}
            placeholder="Describe the goal in your own words"
            aria-describedby="agent-goal-hint"
            className="block min-h-20 w-full resize-y rounded-md border border-input bg-background px-3 py-2 type-body-md text-foreground placeholder:text-muted-foreground"
          />
          <p id="agent-goal-hint" className="type-body-sm text-muted-foreground">
            It searches and reads your workspace, then proposes changes. Nothing changes until you
            approve.
          </p>
          {goal === "" ? (
            <ul aria-label="Examples" className="flex flex-wrap gap-2">
              {EXAMPLES.map((example) => (
                <li key={example}>
                  <Button variant="secondary" onClick={() => setGoal(example)}>
                    {example}
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          {scope.length > 0 ? (
            <ul aria-label="Stay inside these items" className="flex flex-wrap gap-1.5">
              {scope.map((chip) => {
                const Icon = ICON[chip.type];
                return (
                  <li
                    key={`${chip.type}:${chip.id}`}
                    className="inline-flex max-w-full items-center rounded-md bg-secondary"
                  >
                    <span className="flex min-w-0 items-center gap-1.5 py-1 pr-1 pl-2.5 type-label-md">
                      <Icon
                        className="size-4 shrink-0 text-muted-foreground"
                        strokeWidth={1.5}
                        aria-hidden
                      />
                      <span className="truncate">{chip.title || "Untitled"}</span>
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${chip.title || "item"}`}
                      onClick={() => setScope(scope.filter((c) => c !== chip))}
                      className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3.5" strokeWidth={1.5} aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <AddItem
              disabled={scope.length >= MAX_SCOPE}
              onPick={(item) =>
                setScope((all) =>
                  all.some((c) => c.type === item.type && c.id === item.id)
                    ? all
                    : [...all, item].slice(0, MAX_SCOPE),
                )
              }
            />
            <span className="type-body-sm text-muted-foreground">
              {scope.length
                ? `Using only ${scope.length} ${scope.length === 1 ? "item" : "items"}`
                : "Using your whole workspace"}
            </span>
            <Button type="submit" className="ml-auto" disabled={starting || goal.trim() === ""}>
              Start
            </Button>
          </div>
          {error ? (
            <p role="alert" className="type-body-sm text-destructive">
              {error}
            </p>
          ) : null}
        </form>

        {runId ? (
          <RunView key={runId} runId={runId} initial={initial} onChanged={() => router.refresh()} />
        ) : null}
      </div>

      <aside aria-label="Runs">
        <h2 className="type-label-lg">Runs</h2>
        {runs.length === 0 ? (
          <p className="mt-2 type-body-sm text-muted-foreground">Nothing yet.</p>
        ) : (
          <ul
            className="mt-2 flex flex-col divide-y divide-border border-y border-border"
            data-testid="run-list"
          >
            {runs.map((r) => (
              <li key={r.id}>
                <Link
                  href={`/assistant?mode=run&run=${r.id}`}
                  aria-current={r.id === runId ? "true" : undefined}
                  className={`flex flex-col gap-0.5 py-2.5 ${r.id === runId ? "font-semibold" : ""}`}
                >
                  <span className="line-clamp-2 type-body-md break-words">{r.goal}</span>
                  <span className="type-body-sm font-normal text-muted-foreground">
                    {RUN_STATUS_TEXT[r.status] ?? r.status}
                    {r.clientLabel ? ` · ${r.clientLabel}` : ""}
                    {` · ${new Date(r.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </aside>
    </div>
  );
}
