import type { StepSummary } from "./labels";

// A step's summary is built from an allow-list (V3 feature 09 §5): counts, kinds and item refs, nothing else. A tool returns
// whatever it likes; this keeps only what is safe to store, so a title or a line of a note can never reach `agent_steps`.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORD = /^[A-Za-z]{1,24}$/;
const LABEL = /^S\d{1,2}$/;
const NOTES = new Set(["limit", "truncated"]);
const MAX_REFS = 12;

function counts(value: unknown): Record<string, number> | undefined {
  if (!value || typeof value !== "object") return undefined;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (WORD.test(k) && typeof v === "number" && Number.isFinite(v) && v >= 0) {
      out[k] = Math.min(Math.floor(v), 100_000);
    }
  }
  return Object.keys(out).length ? out : undefined;
}

const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0
    ? Math.min(Math.floor(v), 100_000)
    : undefined;

export function sanitizeSummary(raw: unknown): StepSummary {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const out: StepSummary = {};
  const found = num(r.found);
  if (found !== undefined) out.found = found;
  const kinds = counts(r.kinds);
  if (kinds) out.kinds = kinds;
  const tools = counts(r.tools);
  if (tools) out.tools = tools;
  for (const key of ["operations", "applied", "failed"] as const) {
    const n = num(r[key]);
    if (n !== undefined) out[key] = n;
  }
  if (typeof r.limit === "string" && NOTES.has(r.limit)) out.limit = r.limit;
  if (typeof r.note === "string" && NOTES.has(r.note)) out.note = r.note;
  if (typeof r.titlesHidden === "boolean") out.titlesHidden = r.titlesHidden;
  if (Array.isArray(r.refs)) {
    out.refs = r.refs
      .filter(
        (x): x is { type: string; id: string; label?: string } =>
          !!x &&
          typeof x === "object" &&
          WORD.test(String((x as { type?: unknown }).type)) &&
          UUID.test(String((x as { id?: unknown }).id)),
      )
      .slice(0, MAX_REFS)
      .map((x) => ({
        type: x.type,
        id: x.id,
        ...(typeof x.label === "string" && LABEL.test(x.label) ? { label: x.label } : {}),
      }));
  }
  return out;
}
