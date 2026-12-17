"use client";

import { Ban, ChevronRight, CircleCheck, CircleX, Hourglass, Loader } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { RUN_ERROR_TEXT, RUN_STATUS_TEXT } from "@/modules/agents/labels";
import type { RunSnapshot, StepView } from "@/modules/agents/queries";
import { cn } from "@/lib/utils";
import { PlanCard } from "./plan-card";
import { useRun } from "./use-run";

const LIVE = new Set(["PLANNING", "RUNNING"]);

function StepIcon({ step }: { step: StepView }) {
  const cls = "mt-0.5 size-4 shrink-0";
  if (step.inProgress) {
    return <Loader className={cn(cls, "motion-safe:animate-spin")} strokeWidth={1.5} aria-hidden />;
  }
  if (step.status === "FAILED") {
    return <CircleX className={cn(cls, "text-destructive")} strokeWidth={1.5} aria-hidden />;
  }
  return <CircleCheck className={cls} strokeWidth={1.5} aria-hidden />;
}

function Step({ step }: { step: StepView }) {
  const [open, setOpen] = useState(false);
  return (
    <li
      className="flex gap-2.5"
      data-testid="run-step"
      data-status={step.inProgress ? "RUNNING" : step.status}
    >
      <StepIcon step={step} />
      <div className="min-w-0">
        <p className="type-body-md">
          {step.label}
          <span className="sr-only">
            {step.inProgress
              ? " (in progress)"
              : step.status === "FAILED"
                ? " (failed)"
                : " (done)"}
          </span>
        </p>
        {step.memoryIds.length > 0 ? (
          <p className="mt-0.5 type-body-sm" data-testid="step-memories">
            <Link
              href={`/settings/memory?ids=${step.memoryIds.join(",")}`}
              className="text-primary underline"
            >
              See the {step.memoryIds.length === 1 ? "memory" : "memories"} it used
            </Link>
          </p>
        ) : null}
        {step.looked.length > 0 ? (
          <>
            <button
              type="button"
              onClick={() => setOpen(!open)}
              aria-expanded={open}
              className="mt-0.5 inline-flex items-center gap-1 type-body-sm text-muted-foreground hover:text-foreground"
            >
              <ChevronRight
                className={cn(
                  "size-3.5 transition-transform motion-reduce:transition-none",
                  open && "rotate-90",
                )}
                strokeWidth={1.5}
                aria-hidden
              />
              What it looked at ({step.looked.length})
            </button>
            {open ? (
              <ul className="mt-1 flex flex-col gap-0.5 border-l-2 border-border pl-3">
                {step.looked.map((item) => (
                  <li key={`${item.type}:${item.id}`} className="type-body-sm">
                    <Link href={item.href} className="text-primary underline">
                      {item.title}
                    </Link>
                    <span className="text-muted-foreground"> · {item.type}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}
      </div>
    </li>
  );
}

/**
 * One run (V3 feature 09 §6): the goal, a labelled list of what it did (updated while it works, then still there afterwards), its
 * answer with sources, and the approval card. Stop is a real button. Status is words plus an icon.
 */
export function RunView({
  runId,
  initial,
  onChanged,
}: {
  runId: string;
  initial: RunSnapshot | null;
  onChanged?: () => void;
}) {
  const { snapshot, error, refresh } = useRun(runId, initial);
  const [stopping, setStopping] = useState(false);

  async function stop() {
    setStopping(true);
    try {
      const res = await fetch(`/api/agent/runs/${runId}/cancel`, { method: "POST" });
      if (!res.ok) toast.error("Couldn’t stop it. Try again.");
      refresh();
      onChanged?.();
    } finally {
      setStopping(false);
    }
  }

  if (!snapshot) {
    return (
      <p role="status" className="type-body-md text-muted-foreground">
        {error ?? "Loading this run…"}
      </p>
    );
  }
  const { run, steps, plans } = snapshot;
  const live = LIVE.has(run.status);
  const closing = steps.find((s) => s.kind === "NOTE");
  const sources = closing?.looked ?? [];
  const lastLabel = steps.at(-1)?.label ?? "";

  return (
    <article
      aria-label="Run"
      className="flex flex-col gap-5"
      data-testid="run-view"
      data-status={run.status}
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="type-title-sm break-words" data-testid="run-goal">
            {run.goal}
          </h2>
          {run.clientLabel ? (
            <p className="type-body-sm text-muted-foreground">{run.clientLabel}</p>
          ) : null}
          <p
            className="mt-1 inline-flex items-center gap-1.5 type-label-md text-muted-foreground"
            data-testid="run-status"
          >
            {live ? (
              <Loader className="size-3.5 motion-safe:animate-spin" strokeWidth={1.5} aria-hidden />
            ) : run.status === "WAITING_APPROVAL" ? (
              <Hourglass className="size-3.5" strokeWidth={1.5} aria-hidden />
            ) : run.status === "CANCELLED" ? (
              <Ban className="size-3.5" strokeWidth={1.5} aria-hidden />
            ) : run.status === "FAILED" ? (
              <CircleX className="size-3.5 text-destructive" strokeWidth={1.5} aria-hidden />
            ) : (
              <CircleCheck className="size-3.5" strokeWidth={1.5} aria-hidden />
            )}
            {RUN_STATUS_TEXT[run.status] ?? run.status}
          </p>
        </div>
        {live || run.status === "WAITING_APPROVAL" ? (
          <Button
            variant="secondary"
            onClick={() => void stop()}
            disabled={stopping || run.cancelRequested}
          >
            {run.cancelRequested ? "Stopping…" : "Stop"}
          </Button>
        ) : null}
      </header>

      {steps.length > 0 ? (
        <ol aria-label="What it did" className="flex flex-col gap-2.5" data-testid="run-steps">
          {steps.map((s) => (
            <Step key={s.idx} step={s} />
          ))}
        </ol>
      ) : live ? (
        <p className="type-body-md text-muted-foreground">Getting started…</p>
      ) : null}
      {/* A short, polite line for a screen reader: the newest thing it did. */}
      <p role="status" aria-live="polite" className="sr-only">
        {live ? lastLabel : (RUN_STATUS_TEXT[run.status] ?? "")}
      </p>

      {run.status === "FAILED" ? (
        <p role="alert" className="flex items-start gap-1.5 type-body-md text-destructive">
          <CircleX className="mt-0.5 size-4 shrink-0" strokeWidth={1.5} aria-hidden />
          {RUN_ERROR_TEXT[run.errorCode ?? ""] ?? RUN_ERROR_TEXT.INTERNAL_ERROR}
        </p>
      ) : null}
      {run.errorCode === "TIMEOUT" && run.status !== "FAILED" ? (
        <p className="type-body-sm text-muted-foreground">
          It ran out of time, so this is what it had by then.
        </p>
      ) : null}

      {run.answer ? (
        <section aria-label="Answer" className="flex flex-col gap-2">
          <p className="type-body-md whitespace-pre-wrap" data-testid="run-answer">
            {run.answer}
          </p>
          {sources.length > 0 ? (
            <ul aria-label="Sources" className="flex flex-col gap-0.5">
              {sources.map((s) => (
                <li key={`${s.type}:${s.id}`} className="type-body-sm">
                  <span className="text-muted-foreground">{s.label ?? ""} </span>
                  <Link href={s.href} className="text-primary underline">
                    {s.title}
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {plans.map((plan) => (
        <PlanCard
          key={plan.id}
          plan={plan}
          onChanged={() => {
            refresh();
            onChanged?.();
          }}
        />
      ))}
    </article>
  );
}
