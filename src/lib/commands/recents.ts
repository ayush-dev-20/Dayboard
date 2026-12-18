// The last commands run on this device, by id (V3 feature 11 §3). Browser storage only: no server copy and no
// analytics. Every call is wrapped, so blocked or full storage simply means no history. Unknown ids are dropped.

const KEY = "dayboard:recent-commands";
export const MAX_RECENT_COMMANDS = 5;

/** Cleans a stored value: strings only, no repeats, only ids the registry still has, at most five. */
export function cleanRecentCommands(value: unknown, known: (id: string) => boolean): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const id of value) {
    if (typeof id !== "string" || out.includes(id) || !known(id)) continue;
    out.push(id);
  }
  return out.slice(0, MAX_RECENT_COMMANDS);
}

export function readRecentCommands(known: (id: string) => boolean): string[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? cleanRecentCommands(JSON.parse(raw), known) : [];
  } catch {
    return [];
  }
}

/** Puts a command first and keeps the five latest. Returns the new list. */
export function rememberCommand(id: string, known: (id: string) => boolean): string[] {
  const next = cleanRecentCommands([id, ...readRecentCommands(known)], known);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage is blocked or full: the command still runs.
  }
  return next;
}
