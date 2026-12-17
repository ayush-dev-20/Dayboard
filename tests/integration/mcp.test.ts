import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { POST as mcpRoute } from "@/app/api/mcp/route";
import { db } from "@/db/client";
import { agentRuns, agentSteps, auditLog, mcpTokens, notes, tasks } from "@/db/schema";
import { decideApproval } from "@/modules/automations/service";
import { approvalRequests } from "@/db/schema";
import { MCP_GOAL } from "@/modules/agents/mcp/server";
import { createToken, revokeAllTokens, revokeToken } from "@/modules/agents/mcp/tokens";
import { createTestUser, setPreferences, type TestUser } from "./harness";

// V3 feature 09 §7A: an outside AI tool reaches Dayboard only with a token, only through the same staged-and-approved path.

let alice: TestUser;
let bob: TestUser;

beforeAll(async () => {
  alice = await createTestUser("alice-mcp");
  bob = await createTestUser("bob-mcp");
  await setPreferences(alice.id, { mcpEnabled: true });
  await setPreferences(bob.id, { mcpEnabled: true });
});

type McpBody = {
  result: {
    content: { text: string }[];
    isError?: boolean;
    tools: { name: string; inputSchema: Record<string, unknown> }[];
  };
  error?: unknown;
};
let n = 0;
async function rpc(secret: string | null, method: string, params?: unknown) {
  const res = await mcpRoute(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }),
    }),
  );
  return {
    status: res.status,
    body: (res.status === 200 ? await res.json() : null) as McpBody,
    text: "",
  };
}
const call = (secret: string, name: string, args: unknown) =>
  rpc(secret, "tools/call", { name, arguments: args });
const payload = (r: { body: { result: { content: { text: string }[] } } }) =>
  JSON.parse(r.body.result.content[0]!.text);

describe("the MCP endpoint", () => {
  it("refuses a missing, wrong or revoked token with a bare 401", async () => {
    const { token, secret } = await createToken(alice.id, { name: "t1", scopes: ["tasks:read"] });
    expect((await rpc(null, "ping")).status).toBe(401);
    expect((await rpc("dbk_nope-nope-nope-nope-nope-nope", "ping")).status).toBe(401);
    expect((await rpc(secret, "ping")).status).toBe(200);
    await revokeToken(alice.id, token.id);
    expect((await rpc(secret, "ping")).status).toBe(401);
  });

  it("lists only the tools the token's scopes allow", async () => {
    const { secret } = await createToken(alice.id, { name: "reader", scopes: ["tasks:read"] });
    const r = await rpc(secret, "tools/list");
    const names = r.body.result.tools.map((t) => t.name);
    expect(names).toContain("listTasks");
    expect(names).not.toContain("stageCreateNote");
    expect(names).not.toContain("listJournalEntries");
    expect(r.body.result.tools[0]!.inputSchema.$schema).toBeUndefined();
    const denied = await call(secret, "stageCreateNote", { title: "x", body: "y" });
    expect(denied.body.error).toBeTruthy();
  });

  it("stages a plan, changes nothing, and applies once after approval", async () => {
    const { secret } = await createToken(alice.id, {
      name: "writer",
      scopes: ["tasks:read", "tasks:stage", "notes:stage"],
    });
    await rpc(secret, "initialize", { clientInfo: { name: "Claude Code" } });
    const before = (await db.select().from(tasks).where(eq(tasks.userId, alice.id))).length;
    const r = await call(secret, "stageCreateTasks", { items: [{ title: "From outside" }] });
    const out = payload(r);
    expect(out.status).toBe("WAITING_APPROVAL");
    expect((await db.select().from(tasks).where(eq(tasks.userId, alice.id))).length).toBe(before);

    const [plan] = await db
      .select()
      .from(approvalRequests)
      .where(and(eq(approvalRequests.userId, alice.id), eq(approvalRequests.stepRef, out.planId)));
    await decideApproval(alice.id, { id: plan!.id, decision: "APPROVED" });
    // apply is queued as a job; run it directly
    const { applyApprovedPlan } = await import("@/modules/agents/apply");
    await applyApprovedPlan(alice.id, plan!.id);
    await applyApprovedPlan(alice.id, plan!.id);
    expect((await db.select().from(tasks).where(eq(tasks.userId, alice.id))).length).toBe(
      before + 1,
    );
    expect(payload(await call(secret, "getRunStatus", { planId: out.planId })).status).toBe(
      "APPLIED",
    );

    const [audit] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.userId, alice.id), eq(auditLog.proposalId, plan!.id)));
    expect(audit!.source).toBe("MCP");
    const [run] = await db
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.userId, alice.id), eq(agentRuns.origin, "MCP")));
    expect(run!.clientName).toBe("Claude Code");
    expect(run!.goal).toBe(MCP_GOAL);
  });

  it("never sees another person's items", async () => {
    const { secret } = await createToken(alice.id, {
      name: "peek",
      scopes: ["tasks:read", "tasks:stage"],
    });
    const [t] = await db
      .insert(tasks)
      .values({ userId: bob.id, title: "bob private", sortOrder: 0 })
      .returning();
    const r = await call(secret, "stageUpdateTasks", { changes: [{ id: t!.id, title: "hacked" }] });
    expect(r.body.result.isError).toBe(true);
    const list = await call(secret, "listTasks", {});
    expect(JSON.stringify(list.body)).not.toContain("bob private");
  });

  it("stops at once when MCP is switched off or all tokens are revoked", async () => {
    const { secret } = await createToken(bob.id, { name: "off", scopes: ["tasks:read"] });
    expect((await rpc(secret, "ping")).status).toBe(200);
    await setPreferences(bob.id, { mcpEnabled: false });
    expect((await rpc(secret, "ping")).status).toBe(401);
    await setPreferences(bob.id, { mcpEnabled: true });
    expect(await revokeAllTokens(bob.id)).toBeGreaterThan(0);
    expect((await rpc(secret, "ping")).status).toBe(401);
  });

  it("keeps only a hash, shows the secret once, and holds no text in steps", async () => {
    const { token, secret } = await createToken(alice.id, { name: "hash", scopes: ["tasks:read"] });
    const [row] = await db.select().from(mcpTokens).where(eq(mcpTokens.id, token.id));
    expect(row!.tokenHash).not.toContain(secret);
    expect(JSON.stringify(row)).not.toContain(secret);
    const steps = await db.select().from(agentSteps);
    expect(JSON.stringify(steps)).not.toContain(secret);
  });

  it("caps live tokens", async () => {
    const who = await createTestUser("cap-mcp");
    await setPreferences(who.id, { mcpEnabled: true });
    for (let i = 0; i < 5; i++)
      await createToken(who.id, { name: `t${i}`, scopes: ["tasks:read"] });
    await expect(createToken(who.id, { name: "six", scopes: ["tasks:read"] })).rejects.toThrow();
  });
});
void notes;
