// Delivery retry timing and the errors a consumer throws (V3 feature 07 §5). Pure, so the schedule is unit-tested.

/** Wait after the 1st, 2nd, 3rd … failed attempt: 1 min, 5 min, 30 min, 2 h, 6 h (the last repeats). */
export const DELIVERY_BACKOFF_MS = [
  60_000,
  5 * 60_000,
  30 * 60_000,
  2 * 3_600_000,
  6 * 3_600_000,
] as const;

export function deliveryBackoffMs(failedAttempts: number): number {
  const index = Math.min(Math.max(failedAttempts, 1), DELIVERY_BACKOFF_MS.length) - 1;
  return DELIVERY_BACKOFF_MS[index]!;
}

/** How long a claimed delivery is held before another worker may take it (a crashed worker never answers). */
export const DELIVERY_LEASE_MS = 5 * 60_000;
/** A handler that runs longer than this is stopped and counted as a failed attempt. */
export const HANDLER_TIMEOUT_MS = 60_000;

const CODE = /^[A-Z][A-Z0-9_]{1,39}$/;

/**
 * What a handler throws. The `code` is stored and logged; the message is not, so nothing from an event or its entity can
 * leak through an error. Codes are short UPPER_SNAKE words (`PROVIDER_DOWN`, `ACCESS_REVOKED`).
 */
abstract class ConsumerError extends Error {
  constructor(readonly code: string) {
    super(code);
    if (!CODE.test(code)) throw new Error(`Bad error code ${code}`);
  }
}

/** Try again later, on the normal schedule. */
export class RetryableError extends ConsumerError {
  override name = "RetryableError";
}

/** Do not try again: the delivery is dead-lettered at once. */
export class PermanentError extends ConsumerError {
  override name = "PermanentError";
}

/** Nothing to do: the entity is gone, or the person no longer has access. The delivery is marked `SKIPPED`. */
export class SkipDelivery extends ConsumerError {
  override name = "SkipDelivery";
}

/** The code to store for anything a handler threw. Unknown errors are `UNEXPECTED`; their text is never kept. */
export function errorCodeOf(error: unknown): string {
  return error instanceof ConsumerError ? error.code : "UNEXPECTED";
}
