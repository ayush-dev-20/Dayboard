import { sameSecret } from "@/lib/jobs/secret";

// Shared secrets that can be rotated without downtime (V3 feature 13 §9): the current value signs, and both the current
// and the previous value verify. After the previous value has been removed everywhere, only the new one works.

/** True when `given` equals the current secret or, if one is set, the previous one. Constant time for each comparison. */
export function matchesSecret(
  given: string | null | undefined,
  current: string | null | undefined,
  previous?: string | null,
): boolean {
  if (!given) return false;
  let ok = false;
  // Both comparisons always run, so the time does not say which one matched.
  if (current && sameSecret(given, current)) ok = true;
  if (previous && sameSecret(given, previous)) ok = true;
  return ok;
}

/** The secrets a verifier should try, current first. */
export function verificationSecrets(
  current: string | null | undefined,
  previous?: string | null,
): string[] {
  return [current, previous].filter((s): s is string => Boolean(s));
}

/** The bearer value of an Authorization header, or an empty string. */
export function bearer(header: string | null | undefined): string {
  return header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
}
