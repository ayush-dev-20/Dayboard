"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { listThreads } from "@/actions/comments";
import type { ThreadDTO, ThreadsDTO } from "@/lib/comments/dto";

const REFRESH_MS = 30_000;
const ANNOUNCE_GAP_MS = 10_000;

export type ThreadsController = {
  data: ThreadsDTO | null;
  error: string | null;
  announcement: string;
  reload: () => Promise<void>;
  /** Puts a changed thread in the list, or takes it out (null) after its last comment was deleted. */
  replaceThread: (next: ThreadDTO | null, id: string) => void;
};

/**
 * The threads on one task or note, kept fresh (V3 feature 06 §6): loaded when asked for, refreshed on focus and every 30
 * seconds while the tab is visible. `enabled` false does nothing, so a component can take a controller from its parent
 * instead. A new comment from someone else is announced politely, at most once every ten seconds.
 */
export function useThreads(
  targetType: "NOTE" | "TASK",
  targetId: string,
  enabled = true,
): ThreadsController {
  const [data, setData] = useState<ThreadsDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const lastAnnounce = useRef(0);
  const known = useRef<Set<string> | null>(null);

  const load = useCallback(async () => {
    const result = await listThreads({ targetType, targetId });
    if (!result.ok) {
      setError(
        result.error.code === "NOT_FOUND" ? "This isn't available anymore." : result.error.message,
      );
      return;
    }
    setError(null);
    const all = result.data.threads.flatMap((t) => t.comments);
    if (known.current) {
      const fresh = all.find((c) => !known.current!.has(c.id) && c.author && !c.system);
      if (fresh && Date.now() - lastAnnounce.current > ANNOUNCE_GAP_MS) {
        lastAnnounce.current = Date.now();
        setAnnouncement(`New comment from ${fresh.author!.name}`);
      }
    }
    known.current = new Set(all.map((c) => c.id));
    setData(result.data);
  }, [targetType, targetId]);

  useEffect(() => {
    if (!enabled) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads the threads when they are first needed
    void load();
    const tick = () => {
      if (document.visibilityState === "visible") void load();
    };
    const timer = setInterval(tick, REFRESH_MS);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, [enabled, load]);

  const replaceThread = useCallback((next: ThreadDTO | null, id: string) => {
    setData((d) =>
      d
        ? {
            ...d,
            threads: next
              ? d.threads.some((t) => t.id === id)
                ? d.threads.map((t) => (t.id === id ? next : t))
                : [next, ...d.threads]
              : d.threads.filter((t) => t.id !== id),
          }
        : d,
    );
  }, []);

  return { data, error, announcement, reload: load, replaceThread };
}
