"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { cancelRun, getAutomationRun, listAutomationRuns, retryRun } from "@/actions/automations";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Label } from "@/components/ui/label";
import { formatCompact } from "@/lib/dates/relative";
import type { RunListItem, RunStepDTO } from "@/modules/automations/queries";
import { StatusLabel, statusLabel } from "./status";

const FILTERS = [
  "QUEUED",
  "RUNNING",
  "WAITING_APPROVAL",
  "SUCCEEDED",
  "FAILED",
  "SKIPPED",
  "CANCELLED",
] as const;

const duration = (ms: number | null) =>
  ms === null ? "" : ms < 1000 ? "under a second" : `${Math.round(ms / 1000)} s`;

/** The runs, newest first (V3 feature 08 §7): status as text and icon, when, how long, retries, what happened and what to do. */
export function RunsList({
  initial,
  initialNext,
  timeZone,
  nowMs,
  automationId,
}: {
  initial: RunListItem[];
  initialNext: string | null;
  timeZone: string;
  nowMs: number;
  automationId?: string;
}) {
  const router = useRouter();
  const [items, setItems] = useState(initial);
  const [next, setNext] = useState(initialNext);
  const [status, setStatus] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [steps, setSteps] = useState<Record<string, RunStepDTO[]>>({});
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (before?: string, replace = false) => {
      setLoading(true);
      const result = await listAutomationRuns({
        automationId,
        status: status || undefined,
        before,
      });
      setLoading(false);
      if (!result.ok) return void toast.error(result.error.message);
      setItems((cur) => (replace ? result.data.items : [...cur, ...result.data.items]));
      setNext(result.data.nextBefore);
    },
    [automationId, status],
  );

  const first = useRef(true);
  useEffect(() => {
    // The first render already has the list from the server.
    if (first.current) {
      first.current = false;
      return;
    }
    void load(undefined, true);
  }, [status, load]);

  async function toggle(run: RunListItem) {
    if (open === run.id) return setOpen(null);
    setOpen(run.id);
    if (!steps[run.id]) {
      const result = await getAutomationRun({ runId: run.id });
      if (result.ok) setSteps((s) => ({ ...s, [run.id]: result.data.steps }));
    }
  }

  async function act(kind: "retry" | "cancel", run: RunListItem) {
    const result = await (kind === "retry"
      ? retryRun({ runId: run.id })
      : cancelRun({ runId: run.id }));
    if (!result.ok) return void toast.error(result.error.message);
    toast(kind === "retry" ? "Trying again." : "Cancelled.");
    router.refresh();
    void load(undefined, true);
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex max-w-xs flex-col gap-1.5">
        <Label htmlFor="run-filter">Show</Label>
        <NativeSelect id="run-filter" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All runs</option>
          {FILTERS.map((f) => (
            <option key={f} value={f}>
              {statusLabel(f)}
            </option>
          ))}
        </NativeSelect>
      </div>
      {items.length === 0 ? (
        <p className="type-body-md text-muted-foreground">
          No runs yet. They appear here as soon as an automation runs.
        </p>
      ) : (
        <ul aria-label="Runs">
          {items.map((run) => (
            <li key={run.id} className="border-b border-border py-3" data-testid="run-row">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <button
                  type="button"
                  onClick={() => toggle(run)}
                  aria-expanded={open === run.id}
                  className="type-label-lg text-left hover:underline"
                >
                  {run.automationName}
                </button>
                <StatusLabel status={run.status} />
                <span className="type-body-sm text-muted-foreground">
                  {formatCompact(new Date(run.createdAt), new Date(nowMs), timeZone)}
                  {run.durationMs !== null ? ` · ${duration(run.durationMs)}` : ""}
                  {run.retryCount > 0
                    ? ` · ${run.retryCount} ${run.retryCount === 1 ? "retry" : "retries"}`
                    : ""}
                </span>
              </div>
              {run.message ? (
                <p className="mt-0.5 type-body-md text-muted-foreground">{run.message}</p>
              ) : null}
              <div className="mt-1 flex flex-wrap gap-2">
                {run.canRetry ? (
                  <Button variant="secondary" onClick={() => act("retry", run)}>
                    Retry
                  </Button>
                ) : null}
                {run.status === "WAITING_APPROVAL" ? (
                  <Link
                    href="/automations?tab=approvals"
                    className="inline-flex items-center type-label-md text-primary hover:underline"
                  >
                    Review the approval
                  </Link>
                ) : null}
                {run.canCancel ? (
                  <Button variant="ghost" onClick={() => act("cancel", run)}>
                    Cancel run
                  </Button>
                ) : null}
              </div>
              {open === run.id ? (
                <ol
                  className="mt-2 flex flex-col gap-1 border-l-2 border-border pl-4"
                  aria-label="Steps"
                >
                  {(steps[run.id] ?? []).map((s) => (
                    <li key={s.idx} className="type-body-md">
                      <span className="mr-2">
                        <StatusLabel status={s.status} />
                      </span>
                      {s.label}
                      {s.message ? (
                        <span className="block type-body-sm text-destructive">{s.message}</span>
                      ) : null}
                    </li>
                  ))}
                </ol>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {next ? (
        <div>
          <Button variant="secondary" onClick={() => load(next)} disabled={loading}>
            Show older runs
          </Button>
        </div>
      ) : null}
    </div>
  );
}
