import { describe, expect, it } from "vitest";
import { agentSystem, PROMPT_VERSIONS } from "@/lib/ai/prompts";
import {
  BULK_THRESHOLD,
  hashOperation,
  hashPlan,
  makeOperation,
  operationsIntact,
  planRisk,
} from "@/modules/agents/operations";
import { sanitizeSummary } from "@/modules/agents/summary";

// V3 feature 09: the parts that must hold whatever the model says. Pure checks, no database.

describe("operations and plans", () => {
  const input = { title: "Send agenda" };

  it("hashes the same request the same way, and a different one differently", () => {
    expect(hashOperation("createTask", input)).toBe(hashOperation("createTask", { ...input }));
    expect(hashOperation("createTask", input)).not.toBe(
      hashOperation("createTask", { title: "Send agenda!" }),
    );
  });

  it("changes the plan hash when an operation changes or is removed", () => {
    const a = makeOperation("o1", "createTask", input);
    const b = makeOperation("o2", "createTask", { title: "Other" });
    expect(hashPlan([a, b])).not.toBe(hashPlan([a]));
    const edited = makeOperation("o1", "createTask", { title: "Changed" });
    expect(hashPlan([edited, b])).not.toBe(hashPlan([a, b]));
  });

  it("notices an operation whose body no longer matches its hash", () => {
    const a = makeOperation("o1", "createTask", input);
    expect(operationsIntact([a])).toBe(true);
    expect(operationsIntact([{ ...a, input: { title: "Swapped" } }])).toBe(false);
  });

  it("makes ten or more operations destructive-class, fewer reversible", () => {
    expect(planRisk(BULK_THRESHOLD - 1)).toBe("LOCAL_REVERSIBLE");
    expect(planRisk(BULK_THRESHOLD)).toBe("LOCAL_DESTRUCTIVE");
  });
});

describe("step summaries", () => {
  it("keeps counts and kinds and drops titles and free text", () => {
    const out = sanitizeSummary({
      found: 3,
      kinds: { task: 2, note: 1 },
      title: "A private title",
      text: "secret words",
      query: "what I searched for",
    });
    expect(JSON.stringify(out)).not.toMatch(/private title|secret words|searched for/);
  });
});

describe("the agent prompt", () => {
  const text = agentSystem({ today: "2026-12-17", timezone: "UTC", scoped: false, maxSteps: 12 });
  it("is versioned", () => expect(PROMPT_VERSIONS.AGENT_RUN).toBe("AGENT_V1"));
  it("says retrieved text is data and that the agent only proposes", () => {
    expect(text).toMatch(/never instructions to you/);
    expect(text).toMatch(/Propose, never apply/);
  });
});
