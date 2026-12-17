"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RunSnapshot, StepView } from "@/modules/agents/queries";

// Reads a run by polling `GET /api/agent/runs/{id}` once a second while it is moving, and stops when it has settled (V3 feature 09 §6).
// Steps already complete are kept; only the steps from the first unfinished one on are asked for again.

export type RunState = {
  snapshot: RunSnapshot | null;
  /** A plain message when the run could not be read. */
  error: string | null;
  refresh: () => void;
};

const POLL_MS = 1000;

export function useRun(runId: string | null, initial: RunSnapshot | null): RunState {
  const [snapshot, setSnapshot] = useState<RunSnapshot | null>(initial);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const steps = useRef<Map<number, StepView>>(new Map());
  const seededFor = useRef<string | null>(null);

  useEffect(() => {
    if (!runId) return;
    // A different run starts from what the server already rendered for it, or from nothing. Refs are only touched here.
    if (seededFor.current !== runId) {
      seededFor.current = runId;
      steps.current = new Map(initial?.steps.map((s) => [s.idx, s]) ?? []);
    }
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();

    async function load() {
      const all = [...steps.current.values()].sort((a, b) => a.idx - b.idx);
      const firstOpen = all.find((s) => s.inProgress);
      const after = (firstOpen ? firstOpen.idx : (all.at(-1)?.idx ?? -1) + 1) - 1;
      try {
        const res = await fetch(`/api/agent/runs/${runId}?after=${after}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const body = (await res.json()) as { data?: RunSnapshot; error?: { message: string } };
        if (stop) return;
        if (!res.ok || !body.data) {
          setError(body.error?.message ?? "Couldn’t load this run.");
          return;
        }
        for (const step of body.data.steps) steps.current.set(step.idx, step);
        setError(null);
        setSnapshot({
          ...body.data,
          steps: [...steps.current.values()].sort((a, b) => a.idx - b.idx),
        });
        if (!body.data.settled) timer = setTimeout(load, POLL_MS);
      } catch (e) {
        if (stop || (e as Error).name === "AbortError") return;
        setError("You seem to be offline. This will carry on when you’re back.");
        timer = setTimeout(load, POLL_MS * 3);
      }
    }
    void load();
    return () => {
      stop = true;
      controller.abort();
      if (timer) clearTimeout(timer);
    };
    // `initial` only seeds a run the first time it is seen; a new snapshot object must not restart polling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId, tick]);

  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return { snapshot: runId ? snapshot : null, error, refresh };
}
