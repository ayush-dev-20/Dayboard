// The short "Reference" a person can read out to support (V3 feature 13 §2). It is the tail of the correlation id, written
// in Crockford base32 (no I, L, O or U, so it survives being read aloud). It is derived, never stored, and carries nothing
// but a way to find the log lines of one request.

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function supportCode(correlationId: string): string {
  const hex = correlationId.replace(/[^0-9a-f]/gi, "").slice(-8);
  if (hex.length === 0) return "00000";
  let n = Number.parseInt(hex, 16);
  let out = "";
  for (let i = 0; i < 5; i += 1) {
    out = ALPHABET[n % 32] + out;
    n = Math.floor(n / 32);
  }
  return out;
}

/** Whether `code` could be the reference of this id (used by the runbook's "find a request by reference"). */
export function matchesSupportCode(correlationId: string, code: string): boolean {
  return supportCode(correlationId) === code.trim().toUpperCase();
}
