import { AI_COMMANDS } from "./ai";
import { AUTOMATE_COMMANDS } from "./automate";
import { CONTEXT_COMMANDS } from "./context";
import { CREATE_COMMANDS } from "./create";
import { NAVIGATE_COMMANDS } from "./navigate";
import { COMMAND_GROUPS, type Command, type CommandContext, type CommandGroup } from "./types";

// The one command registry (V3 feature 11 §2). Each area contributes its commands in its own file; the menu knows none
// of them. Pure data and small functions: the client and the unit tests import the same list.

export const COMMANDS: readonly Command[] = [
  ...CONTEXT_COMMANDS,
  ...NAVIGATE_COMMANDS,
  ...CREATE_COMMANDS,
  ...AI_COMMANDS,
  ...AUTOMATE_COMMANDS,
];

const BY_ID = new Map(COMMANDS.map((c) => [c.id, c] as const));

export function commandById(id: string): Command | undefined {
  return BY_ID.get(id);
}

/** The commands this person can see right now: `when` is availability only, never authorization. */
export function availableCommands(
  ctx: CommandContext,
  commands: readonly Command[] = COMMANDS,
): Command[] {
  return commands.filter((c) => !c.when || c.when(ctx));
}

/** Groups in display order, dropping the empty ones. Context first, as the spec asks. */
export function inGroups(
  commands: readonly Command[],
): { group: CommandGroup; commands: Command[] }[] {
  return COMMAND_GROUPS.map((group) => ({
    group,
    commands: commands.filter((c) => c.group === group),
  })).filter((g) => g.commands.length > 0);
}
