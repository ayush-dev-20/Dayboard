import type { AIFeature } from "./types";

// The optional monthly soft budget per person (V3 feature 13 §10), as pure functions so the edges are tested exactly. The
// database read that feeds them is in `usage.ts`.
//
// "Soft" means it only switches off the HEAVY features: the ones that can use thousands of tokens in one call. Cheap,
// everyday features (sorting the inbox, extracting tasks) keep working, so a person who hit the cap is not locked out of
// the app's basic help. The per-minute and per-day limits still apply to everything.

export const HEAVY_FEATURES: ReadonlySet<AIFeature> = new Set<AIFeature>([
  "GENERATE_DIAGRAM",
  "REFINE_DIAGRAM",
  "AGENT_RUN",
  "ASSISTANT",
  "WEEKLY_REVIEW",
  "GENERATE_CONTENT",
  "ASK",
]);

export function isHeavyFeature(feature: AIFeature): boolean {
  return HEAVY_FEATURES.has(feature);
}

/** The first instant of this calendar month, in UTC. The budget resets then. */
export function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export function nextMonthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

export type BudgetCheck = { ok: true } | { ok: false; message: string };

export function evaluateBudget(input: {
  feature: AIFeature;
  spentUsd: number;
  budgetUsd: number | undefined;
  now: Date;
}): BudgetCheck {
  const { feature, spentUsd, budgetUsd, now } = input;
  if (budgetUsd === undefined || !isHeavyFeature(feature) || spentUsd < budgetUsd) {
    return { ok: true };
  }
  const resets = nextMonthStart(now).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  return {
    ok: false,
    message: `You've used this month's AI allowance, so this feature is paused until ${resets}. Everyday AI help still works.`,
  };
}
