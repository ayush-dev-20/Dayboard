import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_TOOLS, declarationProblems } from "@/modules/agents/tools/registry";
import { ALLOWED_APPROVAL, type AgentTool } from "@/modules/agents/tools/types";

// V3 feature 09 §2: what the registry declares, checked from the real tool list.

describe("the tool registry", () => {
  it("declares every tool completely", () => {
    expect(declarationProblems(ALL_TOOLS)).toEqual([]);
  });

  it("offers no delete, share, automation or send tool", () => {
    for (const t of ALL_TOOLS) expect(t.name).not.toMatch(/delete|share|automation|send|sql/i);
  });

  it("reports a weak approval policy, a missing field and a read tool that is not read-only", () => {
    const base = ALL_TOOLS.find((t) => t.kind === "stage")!;
    const weak = {
      ...base,
      name: "weak",
      risk: "LOCAL_DESTRUCTIVE",
      approval: "USER_SETTING",
    } as AgentTool;
    expect(declarationProblems([weak]).join()).toMatch(/weaker than risk/);
    const noScope = { ...base, name: "noscope", scope: undefined } as unknown as AgentTool;
    expect(declarationProblems([noScope]).join()).toMatch(/no scope/);
    const badRead = {
      ...ALL_TOOLS.find((t) => t.kind === "read")!,
      name: "r2",
      risk: "LOCAL_REVERSIBLE",
    } as AgentTool;
    expect(declarationProblems([badRead]).join()).toMatch(/must be READ_ONLY/);
  });

  it("never lets a destructive risk be approved by a setting", () => {
    expect(ALLOWED_APPROVAL.LOCAL_DESTRUCTIVE).toEqual(["ALWAYS"]);
    expect(ALLOWED_APPROVAL.READ_ONLY).toEqual(["NEVER"]);
  });

  it("keeps read tools from importing any mutation", () => {
    const src = readFileSync(
      path.resolve(__dirname, "../../src/modules/agents/tools/read.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/@\/db\/mutations/);
  });
});
