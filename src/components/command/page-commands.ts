"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import type { PageCommandId } from "@/lib/commands/types";

// Context commands (V3 feature 11 §2, ADR 0031). The page that is open says what it can do right now, by mounting
// `usePageCommands` with a handler per command. The command menu lists exactly those and calls the handler, so:
//  - a viewer's read-only note never offers Share (the page leaves the handler out),
//  - nothing is ever fired at a page that is not there, and
//  - the page keeps its own state (dialogs, popovers) private.
// The handler goes through the same action the page's own button uses, so the server checks access again.

type Handlers = Partial<Record<PageCommandId, () => void>>;
type Entry = { id: symbol; handlers: Handlers };

let entries: Entry[] = [];
let snapshot: ReadonlySet<PageCommandId> = new Set();
const listeners = new Set<() => void>();

function publish() {
  const ids = new Set<PageCommandId>();
  for (const entry of entries)
    for (const id of Object.keys(entry.handlers)) ids.add(id as PageCommandId);
  snapshot = ids;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const EMPTY: ReadonlySet<PageCommandId> = new Set();

/** The context commands the mounted pages offer. A new set only when the list really changes. */
export function usePageCommandIds(): ReadonlySet<PageCommandId> {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => EMPTY,
  );
}

/** Runs a page's handler. Returns false when no mounted page offers it (the page changed while the menu was open). */
export function runPageCommand(id: PageCommandId): boolean {
  // The most recently mounted page wins, such as a peek dialog over a list.
  for (let i = entries.length - 1; i >= 0; i--) {
    const handler = entries[i]!.handlers[id];
    if (handler) {
      handler();
      return true;
    }
  }
  return false;
}

/**
 * Offer context commands from a page. Pass a handler only for what the person can do right now; leave the rest out
 * (or `undefined`). The handlers may change on every render: the latest ones are always called.
 */
export function usePageCommands(handlers: { [K in PageCommandId]?: (() => void) | undefined }) {
  const latest = useRef<Handlers>({});
  useEffect(() => {
    latest.current = handlers as Handlers;
  });
  const offered = (Object.keys(handlers) as PageCommandId[])
    .filter((id) => handlers[id])
    .sort()
    .join(",");

  useEffect(() => {
    if (!offered) return;
    const id = Symbol("page-commands");
    const wrapped: Handlers = {};
    for (const key of offered.split(",") as PageCommandId[]) {
      wrapped[key] = () => latest.current[key]?.();
    }
    entries = [...entries, { id, handlers: wrapped }];
    publish();
    return () => {
      entries = entries.filter((e) => e.id !== id);
      publish();
    };
  }, [offered]);
}
