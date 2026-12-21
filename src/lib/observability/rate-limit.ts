// A small fixed-window limiter for the endpoints that are secret-gated or cheap to call (V3 feature 13 §9): the metrics
// scrape, the job tick, collaboration tokens. It lives in the process's memory, which is right for the one-instance
// baseline in the spec; with several web instances each keeps its own count, so the limit is per instance, not global.

type Bucket = { count: number; resetAt: number };

export type Limiter = {
  /** Counts one hit for `key`. `ok` is false once the window's allowance is used; `retryAfterSeconds` says when it resets. */
  hit(key: string, now?: number): { ok: boolean; remaining: number; retryAfterSeconds: number };
  size(): number;
};

export function createLimiter(options: {
  max: number;
  windowMs: number;
  maxKeys?: number;
}): Limiter {
  const buckets = new Map<string, Bucket>();
  const maxKeys = options.maxKeys ?? 5000;

  function sweep(now: number) {
    for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key);
    // Still too many (a flood of distinct keys): drop the oldest, so memory stays bounded.
    while (buckets.size > maxKeys) {
      const first = buckets.keys().next().value;
      if (first === undefined) break;
      buckets.delete(first);
    }
  }

  return {
    hit(key, now = Date.now()) {
      if (buckets.size >= maxKeys) sweep(now);
      let bucket = buckets.get(key);
      if (!bucket || bucket.resetAt <= now) {
        bucket = { count: 0, resetAt: now + options.windowMs };
        buckets.set(key, bucket);
      }
      bucket.count += 1;
      const ok = bucket.count <= options.max;
      return {
        ok,
        remaining: Math.max(0, options.max - bucket.count),
        retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
      };
    },
    size: () => buckets.size,
  };
}

/** The caller's address as the proxy reports it, for keying a limiter. Never stored, never logged. */
export function clientKey(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers.get("x-real-ip") || "unknown";
}
