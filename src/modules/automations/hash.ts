import { createHash } from "node:crypto";

// What an approval is bound to (V3 feature 08 §4): a fingerprint of the action, its settings and the item it acts on.

/** A stable fingerprint of what a step would do and to which item: what an approval is bound to. */
export function inputHash(
  type: string,
  config: unknown,
  subject: { type: string; id: string } | null,
): string {
  const canonical = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(canonical)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v as Record<string, unknown>)
              .filter(([, x]) => x !== undefined)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, x]) => [k, canonical(x)]),
          )
        : v;
  return createHash("sha256")
    .update(
      JSON.stringify(
        canonical({
          type,
          config,
          subject: subject ? { type: subject.type, id: subject.id } : null,
        }),
      ),
    )
    .digest("hex");
}
