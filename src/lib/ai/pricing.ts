// A small, hand-kept price table for the cost estimate (V3 feature 13 §10). Prices are US dollars per MILLION tokens.
//
// These numbers are an ESTIMATE: they were entered by hand on the date below and are not read from any provider. Check
// them against the provider's price page whenever a model changes, and update `PRICES_AS_OF`. A model that is not listed
// is "unpriced": its calls and tokens are counted, but they add nothing to the dollar total, and the operator page says so.

export const PRICES_AS_OF = "2026-12-21";

type Price = { input: number; output: number };

// Matched by the longest key that the model name starts with.
const PRICES: Record<string, Price> = {
  "claude-sonnet": { input: 3, output: 15 },
  "claude-haiku": { input: 1, output: 5 },
  "claude-opus": { input: 15, output: 75 },
  "gemini-3.5-flash-lite": { input: 0.1, output: 0.4 },
  "gemini-2.5-flash-lite": { input: 0.1, output: 0.4 },
  "gemini-3.5-flash": { input: 0.3, output: 2.5 },
  "gemini-2.5-flash": { input: 0.3, output: 2.5 },
  // Embeddings are billed on input only.
  "gemini-embedding": { input: 0.15, output: 0 },
  // The test provider costs nothing.
  mock: { input: 0, output: 0 },
};

const KEYS = Object.keys(PRICES).sort((a, b) => b.length - a.length);

export function priceFor(model: string): Price | null {
  const key = KEYS.find((k) => model.startsWith(k));
  return key ? (PRICES[key] ?? null) : null;
}

/** The estimated cost of one call in US dollars, or `null` when the model is not in the table. */
export function estimateCostUsd(
  model: string,
  inputTokens: number | null | undefined,
  outputTokens: number | null | undefined,
): number | null {
  const price = priceFor(model);
  if (!price) return null;
  return ((inputTokens ?? 0) * price.input + (outputTokens ?? 0) * price.output) / 1_000_000;
}
