import "server-only";
import { calendarConnected, memoryOn, READ_TOOLS } from "./read";
import { STAGE_TOOLS } from "./stage";
import { ALLOWED_APPROVAL, has, type AgentTool, type ToolContext, type ToolScope } from "./types";

// The whole of what an agent can do (V3 feature 09 §2). There is no delete tool, no sharing tool, no automation tool, no tool that
// sends anything outside the app and no database access. `getMemories` (feature 10) is a read tool offered only while the person's
// memory is on (and, over MCP, only with the `memories:read` scope).

export const ALL_TOOLS: readonly AgentTool[] = [...READ_TOOLS, ...STAGE_TOOLS];

const byName = new Map(ALL_TOOLS.map((t) => [t.name, t]));
export const toolByName = (name: string): AgentTool | undefined => byName.get(name);

/** What is wrong with a set of declarations, in words. The unit test asserts this is empty for the real registry. */
export function declarationProblems(tools: readonly AgentTool[]): string[] {
  const problems: string[] = [];
  const names = new Set<string>();
  for (const t of tools) {
    const where = t.name || "(unnamed)";
    if (!t.name) problems.push("a tool has no name");
    if (names.has(t.name)) problems.push(`${where}: duplicate name`);
    names.add(t.name);
    if (!t.description?.trim()) problems.push(`${where}: no description`);
    if (!t.inputSchema || typeof t.inputSchema.safeParse !== "function") {
      problems.push(`${where}: no Zod input schema`);
    }
    if (!t.scope) problems.push(`${where}: no scope`);
    if (!t.risk) problems.push(`${where}: no risk class`);
    if (!t.approval) problems.push(`${where}: no approval policy`);
    if (!t.auditEvent?.startsWith("agent.")) problems.push(`${where}: no audit event`);
    if (typeof t.summarize !== "function") problems.push(`${where}: no summarize`);
    if (typeof t.execute !== "function") problems.push(`${where}: no execute`);
    if (t.risk && t.approval && !ALLOWED_APPROVAL[t.risk].includes(t.approval)) {
      problems.push(`${where}: approval ${t.approval} is weaker than risk ${t.risk} allows`);
    }
    if (t.kind === "read" && t.risk !== "READ_ONLY")
      problems.push(`${where}: a read tool must be READ_ONLY`);
    if (t.kind === "stage" && t.risk === "READ_ONLY")
      problems.push(`${where}: a stage tool cannot be READ_ONLY`);
    if (t.kind === "stage" && !t.produces?.length)
      problems.push(`${where}: a stage tool names what it produces`);
  }
  return problems;
}

function offered(tool: AgentTool, scopes: ReadonlySet<ToolScope> | null): boolean {
  if (scopes === null) return true;
  return scopes.has(tool.scope) || (tool.anyOf ?? []).some((s) => scopes.has(s));
}

/**
 * The tools this caller may use right now: filtered by the scopes held, and by what is available (the calendar tool only
 * while a calendar is connected).
 */
export async function availableTools(input: {
  userId: string;
  scopes: ReadonlySet<ToolScope> | null;
}): Promise<AgentTool[]> {
  const out = ALL_TOOLS.filter((t) => offered(t, input.scopes));
  let result = out;
  if (result.some((t) => t.name === "getCalendar") && !(await calendarConnected(input.userId))) {
    result = result.filter((t) => t.name !== "getCalendar");
  }
  // Memory is offered only while the person has it on (V3 feature 10).
  if (result.some((t) => t.name === "getMemories") && !(await memoryOn(input.userId))) {
    result = result.filter((t) => t.name !== "getMemories");
  }
  return result;
}

export { has };
export type { ToolContext };
