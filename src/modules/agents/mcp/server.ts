import "server-only";
import { and, count, desc, eq, gt, gte, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { agentPlans, agentRuns, agentSteps, notifications } from "@/db/schema";
import { SourceRegistry } from "@/lib/ai/assistant/registry";
import { MAX_ITEMS } from "@/lib/ai/context";
import { getUserToday } from "@/lib/dates/today";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { uuidv7 } from "@/lib/ids";
import { logger } from "@/lib/logger";
import { getPreferences } from "@/lib/preferences";
import { MAX_PLAN_OPERATIONS } from "../operations";
import { buildOperations, createPlan } from "../plan";
import { recordStep } from "../steps";
import { availableTools, toolByName } from "../tools/registry";
import type { AgentTool, ToolContext } from "../tools/types";
import type { Authenticated } from "./tokens";

// The Model Context Protocol endpoint (V3 feature 09 §7A, docs/decisions/0025). A stateless JSON-RPC 2.0 handler over HTTP: every
// request is checked on its own. Read tools return data. A stage tool makes a plan and its approval at once and says so; nothing
// from an external tool is ever applied without the person's own approval in the app (stricter than the in-app agent).

export const PROTOCOL_VERSION = "2025-06-18";
const MAX_OUTPUT_CHARS = 30_000;
const BURST_QUIET_MS = 30 * 60_000;
const MAX_PENDING_PLANS = 20;
// The run row needs a goal; an outside tool has none we keep, so every burst carries this fixed line, never the tool's words.
export const MCP_GOAL = "Requests from an outside AI tool";
const SERVER_INFO = { name: "dayboard", version: "1.0.0" };

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: unknown };
type RpcResponse =
  | { jsonrpc: "2.0"; id: string | number | null; result: unknown }
  | { jsonrpc: "2.0"; id: string | number | null; error: { code: number; message: string } };

const ok = (id: Rpc["id"], result: unknown): RpcResponse => ({
  jsonrpc: "2.0",
  id: id ?? null,
  result,
});
const fail = (id: Rpc["id"], code: number, message: string): RpcResponse => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

const getRunStatus: AgentTool<{ planId: string }> = {
  name: "getRunStatus",
  description:
    "Check what happened to a plan you proposed: WAITING_APPROVAL, APPLIED, REJECTED, EXPIRED, CANCELLED or FAILED. Takes the planId returned when you proposed it.",
  inputSchema: z.object({ planId: z.string().uuid() }),
  scope: "tasks:read",
  anyOf: ["notes:read", "tasks:stage", "notes:stage", "comments:stage"],
  risk: "READ_ONLY",
  approval: "NEVER",
  auditEvent: "agent.status.read",
  kind: "read",
  summarize: () => ({}),
  execute: async () => ({ text: "" }),
};

/** The JSON Schema a client sees for a tool, from the same Zod schema that validates the call. */
function jsonSchemaOf(tool: AgentTool): Record<string, unknown> {
  const schema = z.toJSONSchema(tool.inputSchema, { unrepresentable: "any" }) as Record<
    string,
    unknown
  >;
  delete schema.$schema;
  return schema;
}

async function offeredTools(auth: Authenticated) {
  const tools = await availableTools({ userId: auth.userId, scopes: auth.scopes });
  return [...tools, getRunStatus];
}

function cap(text: string): string {
  return text.length > MAX_OUTPUT_CHARS
    ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n[cut: too long]`
    : text;
}

function toolResult(text: string, isError = false) {
  return { content: [{ type: "text", text: cap(text) }], isError };
}

/** Today's calls by this token, counted from steps already recorded, so there is no second counter to keep in step. */
async function checkRate(auth: Authenticated, now: Date) {
  const [minute] = await db
    .select({ n: count() })
    .from(agentSteps)
    .innerJoin(agentRuns, eq(agentRuns.id, agentSteps.runId))
    .where(
      and(
        eq(agentRuns.tokenId, auth.tokenId),
        gte(agentSteps.startedAt, new Date(now.getTime() - 60_000)),
      ),
    );
  if ((minute?.n ?? 0) >= env.MCP_RATE_PER_MINUTE) {
    throw new AppError("RATE_LIMITED", "Too many calls. Slow down.", { retryAfterSeconds: 30 });
  }
  const [day] = await db
    .select({ n: count() })
    .from(agentSteps)
    .innerJoin(agentRuns, eq(agentRuns.id, agentSteps.runId))
    .where(
      and(
        eq(agentRuns.tokenId, auth.tokenId),
        gte(agentSteps.startedAt, new Date(now.getTime() - 86_400_000)),
      ),
    );
  if ((day?.n ?? 0) >= env.MCP_DAILY_LIMIT) {
    throw new AppError("RATE_LIMITED", "Today’s limit for this token is used.", {
      retryAfterSeconds: 3600,
    });
  }
}

/** One run row per burst of calls from a token: a new one after half an hour of quiet. It holds no text, only the client's name. */
async function burstRun(
  auth: Authenticated,
  clientName: string | null,
  now: Date,
): Promise<string> {
  const [recent] = await db
    .select({ id: agentRuns.id, createdAt: agentRuns.createdAt })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.tokenId, auth.tokenId),
        gt(agentRuns.createdAt, new Date(now.getTime() - BURST_QUIET_MS)),
      ),
    )
    .orderBy(desc(agentRuns.createdAt))
    .limit(1);
  if (recent) {
    const [last] = await db
      .select({ at: agentSteps.endedAt })
      .from(agentSteps)
      .where(eq(agentSteps.runId, recent.id))
      .orderBy(desc(agentSteps.idx))
      .limit(1);
    const lastAt = last?.at ?? recent.createdAt;
    if (now.getTime() - lastAt.getTime() < BURST_QUIET_MS) return recent.id;
  }
  const id = uuidv7();
  await db.insert(agentRuns).values({
    id,
    userId: auth.userId,
    goal: MCP_GOAL,
    status: "COMPLETED",
    origin: "MCP",
    tokenId: auth.tokenId,
    clientName,
    correlationId: uuidv7(),
    startedAt: now,
    endedAt: now,
  });
  return id;
}

async function pendingMcpPlans(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(agentPlans)
    .innerJoin(agentRuns, eq(agentRuns.id, agentPlans.runId))
    .where(
      and(
        eq(agentPlans.userId, userId),
        eq(agentPlans.status, "PENDING"),
        eq(agentRuns.origin, "MCP"),
      ),
    );
  return row?.n ?? 0;
}

async function planStatus(auth: Authenticated, planId: string) {
  const [row] = await db
    .select({ status: agentPlans.status, runId: agentPlans.runId })
    .from(agentPlans)
    .innerJoin(agentRuns, eq(agentRuns.id, agentPlans.runId))
    .where(
      and(
        eq(agentPlans.id, planId),
        eq(agentPlans.userId, auth.userId),
        eq(agentRuns.tokenId, auth.tokenId),
      ),
    )
    .limit(1);
  if (!row) throw new AppError("NOT_FOUND");
  return row.status === "PENDING" ? "WAITING_APPROVAL" : row.status;
}

async function callTool(auth: Authenticated, clientName: string | null, params: unknown) {
  const parsed = z
    .object({ name: z.string().max(80), arguments: z.record(z.string(), z.unknown()).optional() })
    .safeParse(params);
  if (!parsed.success) return { error: fail(null, -32602, "Invalid params") };
  const { name } = parsed.data;
  const offered = await offeredTools(auth);
  const tool = offered.find((t) => t.name === name);
  if (!tool) return { error: fail(null, -32602, `Unknown tool: ${name}`) };

  const now = new Date();
  await checkRate(auth, now);
  const runId = await burstRun(auth, clientName, now);
  const kind = tool.kind === "stage" ? "STAGE" : "TOOL";
  const input = tool.inputSchema.safeParse(parsed.data.arguments ?? {});
  if (!input.success) {
    await recordStep(runId, {
      kind,
      toolName: name,
      status: "FAILED",
      errorCode: "VALIDATION_ERROR",
    });
    return {
      result: toolResult(
        `Invalid arguments: ${input.error.issues.map((i) => i.path.join(".") + " " + i.message).join("; ")}`,
        true,
      ),
    };
  }

  try {
    if (tool === getRunStatus) {
      const status = await planStatus(auth, (input.data as { planId: string }).planId);
      await recordStep(runId, { kind, toolName: name, status: "OK", summary: {} });
      return { result: toolResult(JSON.stringify({ status })) };
    }

    const prefs = await getPreferences(auth.userId);
    const ctx: ToolContext = {
      userId: auth.userId,
      origin: "MCP",
      prefs: { timezone: prefs.timezone, startOfDay: prefs.startOfDay.slice(0, 5) },
      today: getUserToday({ timezone: prefs.timezone, startOfDay: prefs.startOfDay }),
      scope: null,
      registry: new SourceRegistry(MAX_ITEMS, 30_000),
      scopes: auth.scopes,
      seesEventTitles: prefs.planningSeesTitles,
    };
    const outcome = await toolByName(name)!.execute(ctx, input.data);
    const operations = outcome.operations ?? [];

    if (tool.kind === "read") {
      await recordStep(runId, {
        kind,
        toolName: name,
        status: "OK",
        summary: tool.summarize(input.data, outcome),
      });
      return { result: toolResult(outcome.text) };
    }

    if (operations.length === 0) {
      await recordStep(runId, { kind, toolName: name, status: "FAILED", errorCode: "NOT_STAGED" });
      return { result: toolResult(outcome.text || "Nothing was proposed.", true) };
    }
    if ((await pendingMcpPlans(auth.userId)) >= MAX_PENDING_PLANS) {
      await recordStep(runId, {
        kind,
        toolName: name,
        status: "FAILED",
        errorCode: "TOO_MANY_PENDING",
      });
      return {
        result: toolResult(
          "Too many proposals are waiting for the person to review. Try again after they have.",
          true,
        ),
      };
    }
    const plan = await db.transaction(async (tx) => {
      const created = await createPlan(tx, {
        userId: auth.userId,
        runId,
        operations: buildOperations(operations.slice(0, MAX_PLAN_OPERATIONS)),
        // An external tool's plan always waits for the person, whatever their setting says.
        autoApprove: false,
      });
      await tx.insert(notifications).values({
        userId: auth.userId,
        kind: "AGENT_APPROVAL",
        resourceType: "AGENT_RUN",
        resourceId: runId,
      });
      return created;
    });
    await recordStep(runId, {
      kind,
      toolName: name,
      status: "OK",
      summary: tool.summarize(input.data, outcome),
    });
    return {
      result: toolResult(
        JSON.stringify({
          planId: plan.planId,
          status: "WAITING_APPROVAL",
          summary: plan.summary,
          note: "Nothing has changed yet. The person must approve this in Dayboard (Automations → Approvals).",
        }),
      ),
    };
  } catch (error) {
    const code = error instanceof AppError ? error.code : "INTERNAL_ERROR";
    if (error instanceof AppError && error.code === "RATE_LIMITED") throw error;
    if (!(error instanceof AppError)) logger.warn("an mcp tool failed", { tool: name, error });
    await recordStep(runId, { kind, toolName: name, status: "FAILED", errorCode: code });
    return { result: toolResult(code === "NOT_FOUND" ? "Not found." : "That didn’t work.", true) };
  }
}

/** Handles one JSON-RPC message. Returns null for a notification (no reply). */
export async function handleRpc(auth: Authenticated, message: Rpc): Promise<RpcResponse | null> {
  const id = message.id;
  const isNotification = id === undefined;
  if (message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return fail(id, -32600, "Invalid request");
  }
  switch (message.method) {
    case "initialize": {
      const info = (message.params as { clientInfo?: { name?: unknown } } | undefined)?.clientInfo;
      const client = typeof info?.name === "string" ? info.name.slice(0, 60) : null;
      // Stateless: the client's own name is kept on the burst run, so the Approvals list can say "From Claude Code".
      const runId = await burstRun(auth, client, new Date());
      if (client) {
        await db
          .update(agentRuns)
          .set({ clientName: client })
          .where(and(eq(agentRuns.id, runId), isNull(agentRuns.clientName)));
      }
      return ok(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions:
          "Dayboard tools. Reading returns the person's data. Anything you propose waits for their approval in the app; nothing changes until they approve.",
      });
    }
    case "notifications/initialized":
    case "notifications/cancelled":
      return null;
    case "ping":
      return ok(id, {});
    case "tools/list": {
      const tools = await offeredTools(auth);
      return ok(id, {
        tools: tools.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: jsonSchemaOf(t),
        })),
      });
    }
    case "tools/call": {
      try {
        const out = await callTool(auth, null, message.params);
        if ("error" in out && out.error) return { ...out.error, id: id ?? null };
        return ok(id, out.result);
      } catch (error) {
        if (error instanceof AppError && error.code === "RATE_LIMITED") {
          return ok(id, toolResult("Rate limit reached. Try again shortly.", true));
        }
        throw error;
      }
    }
    default:
      return isNotification ? null : fail(id, -32601, "Method not found");
  }
}
