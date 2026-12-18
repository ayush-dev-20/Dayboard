import type { Command } from "./types";

// Matching typed text to commands (V3 feature 11 §3). Small and pure so it can be tested without the menu. cmdk's own
// filter stays off, because search hits are filtered by the server and must keep their order.

export type CommandQuery = {
  /** A leading `>` shows commands only, across every group. */
  commandsOnly: boolean;
  /** What is left to match, lower-cased and trimmed. */
  text: string;
};

export function parseCommandQuery(raw: string): CommandQuery {
  const trimmed = raw.trimStart();
  const commandsOnly = trimmed.startsWith(">");
  const text = (commandsOnly ? trimmed.slice(1) : trimmed)
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
  return { commandsOnly, text };
}

// 0 = no match. Higher is closer: the title starts with the text, a word in it does, the title contains it, a keyword
// does, then every typed word is found somewhere in the title or keywords.
function score(command: Command, text: string): number {
  const title = command.title.toLowerCase();
  if (title === text) return 100;
  if (title.startsWith(text)) return 90;
  if (title.split(/[\s:…]+/).some((w) => w.startsWith(text))) return 80;
  if (title.includes(text)) return 70;
  const words = (command.keywords ?? []).map((k) => k.toLowerCase());
  if (words.some((k) => k.startsWith(text))) return 60;
  if (words.some((k) => k.includes(text))) return 50;
  const parts = text.split(" ");
  if (parts.length > 1) {
    const haystack = `${title} ${words.join(" ")}`;
    if (parts.every((p) => haystack.includes(p))) return 40;
  }
  return 0;
}

/** Matching commands, closest first; ties keep registry order. An empty `text` matches nothing. */
export function matchCommands(commands: readonly Command[], text: string): Command[] {
  if (!text) return [];
  return commands
    .map((command, index) => ({ command, index, score: score(command, text) }))
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((m) => m.command);
}

/** True when the best match is close enough that commands should come before search hits (a short query). */
export function commandsFirst(commands: readonly Command[], text: string): boolean {
  if (text.length > 12) return false;
  const best = matchCommands(commands, text)[0];
  return best ? score(best, text) >= 80 : false;
}
