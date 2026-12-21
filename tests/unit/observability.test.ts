import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluateBudget, isHeavyFeature, monthStart, nextMonthStart } from "@/lib/ai/budget";
import { estimateCostUsd, priceFor } from "@/lib/ai/pricing";
import { signCollabToken, verifyCollabToken } from "@/lib/collab/token";
import { logger, setLogComponent } from "@/lib/logger";
import {
  ALLOWED_LABELS,
  assertAllowedLabels,
  counter,
  createTestMetrics,
  safeLabelValue,
  statusClass,
} from "@/lib/observability/metrics";
import { clientKey, createLimiter } from "@/lib/observability/rate-limit";
import { bearer, matchesSecret, verificationSecrets } from "@/lib/observability/secrets";
import { matchesSupportCode, supportCode } from "@/lib/observability/support-code";
import { tracingConfig } from "@/lib/observability/trace";
import { isOperator } from "@/modules/admin/access";
import { formatSeconds, formatUsd, percent } from "@/modules/admin/format";
import { correlationIdFrom, currentEventContext, withEventContext } from "@/modules/events/context";
import { uuidv7 } from "@/lib/ids";
import { Registry } from "@prometheus-io/client";

// V3 feature 13, the pure parts: ids, labels, limits, secrets, prices and the operator page's rules.

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("correlation ids", () => {
  it("survive async boundaries and nested work", async () => {
    const id = uuidv7();
    const seen: (string | undefined)[] = [];
    await withEventContext({ correlationId: id }, async () => {
      seen.push(currentEventContext()?.correlationId);
      await new Promise((r) => setTimeout(r, 5));
      seen.push(currentEventContext()?.correlationId);
      await Promise.all([
        (async () => {
          await Promise.resolve();
          seen.push(currentEventContext()?.correlationId);
        })(),
        withEventContext({ source: "SYSTEM" }, async () => {
          await new Promise((r) => setTimeout(r, 1));
          seen.push(currentEventContext()?.correlationId);
        }),
      ]);
    });
    expect(seen).toEqual([id, id, id, id]);
    expect(currentEventContext()).toBeUndefined();
  });

  it("accepts a request id only when it is a UUID", () => {
    const good = uuidv7();
    expect(correlationIdFrom(good.toUpperCase())).toBe(good);
    expect(correlationIdFrom("x".repeat(500))).not.toBe("x".repeat(500));
    expect(correlationIdFrom("<script>")).toMatch(/^[0-9a-f-]{36}$/);
    expect(correlationIdFrom(null)).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("support code", () => {
  it("is five readable characters, derived from the id and stable", () => {
    const id = "0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b";
    const code = supportCode(id);
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}$/);
    expect(supportCode(id)).toBe(code);
    expect(matchesSupportCode(id, code.toLowerCase())).toBe(true);
    expect(supportCode(uuidv7())).not.toBe(supportCode(uuidv7()));
  });

  it("never contains the characters that are easy to misread", () => {
    for (let i = 0; i < 200; i += 1) expect(supportCode(uuidv7())).not.toMatch(/[ILOU]/);
  });
});

describe("log shape", () => {
  function capture() {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(String(line)));
    vi.spyOn(console, "error").mockImplementation((line: string) => void lines.push(String(line)));
    vi.spyOn(console, "warn").mockImplementation((line: string) => void lines.push(String(line)));
    return lines;
  }

  it("carries time, level, msg, component and the correlation id in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("LOG_LEVEL", "debug");
    setLogComponent("worker");
    const lines = capture();
    const id = uuidv7();
    withEventContext({ correlationId: id }, () =>
      logger.info("job done", { jobType: "x", count: 3 }),
    );
    logger.info("outside");
    setLogComponent("web");

    const inside = JSON.parse(lines[0]!);
    expect(inside).toMatchObject({
      level: "info",
      msg: "job done",
      component: "worker",
      correlationId: id,
      jobType: "x",
      count: 3,
    });
    expect(new Date(inside.time).toString()).not.toBe("Invalid Date");
    // Outside any unit of work the id is null by design (ADR 0024).
    expect(JSON.parse(lines[1]!).correlationId).toBeNull();
  });

  it("redacts secrets by key and lets an explicit id win over the ambient one", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("LOG_LEVEL", "debug");
    const lines = capture();
    const explicit = uuidv7();
    withEventContext({ correlationId: uuidv7() }, () =>
      logger.warn("x", { correlationId: explicit, apiKey: "sk-secret", token: "t" }),
    );
    const line = JSON.parse(lines[0]!);
    expect(line.correlationId).toBe(explicit);
    expect(line.apiKey).toBe("[redacted]");
    expect(line.token).toBe("[redacted]");
    expect(lines[0]).not.toContain("sk-secret");
  });
});

describe("metric labels", () => {
  it("refuses a label that is not on the allow-list", () => {
    expect(() => assertAllowedLabels(["feature", "status"])).not.toThrow();
    expect(() => assertAllowedLabels(["user_id"])).toThrow(/allow-list/);
    expect(() =>
      counter(new Registry(), {
        name: "bad_total",
        help: "x",
        // @ts-expect-error: the type already forbids it; the runtime check is the backstop
        labelNames: ["email"],
      }),
    ).toThrow();
  });

  it("turns ids, emails and free text into 'other' and keeps plain names", () => {
    expect(safeLabelValue("AGENT_RUN")).toBe("AGENT_RUN");
    expect(safeLabelValue("notes.list")).toBe("notes.list");
    expect(safeLabelValue(uuidv7())).toBe("other");
    expect(safeLabelValue("someone@example.com")).toBe("other");
    expect(safeLabelValue("a note about my divorce")).toBe("other");
    expect(safeLabelValue("x".repeat(80))).toBe("other");
    expect(safeLabelValue(undefined)).toBe("other");
  });

  it("publishes only allow-listed label names, and no value that looks like an id", async () => {
    const m = createTestMetrics();
    m.httpRequests.inc({ route_group: "notes", status_class: statusClass(200) });
    m.aiCalls.inc({ feature: uuidv7(), status: "SUCCESS" });
    const text = await m.registry.metrics();
    expect(text).toContain('route_group="notes"');
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}/);
    const names = new Set<string>();
    for (const metric of await m.registry.getMetricsAsJSON()) {
      for (const label of (metric as { labelNames?: string[] }).labelNames ?? []) names.add(label);
    }
    for (const name of names) expect(ALLOWED_LABELS as readonly string[]).toContain(name);
  });

  it("classes statuses", () => {
    expect([200, 302, 404, 503].map(statusClass)).toEqual(["2xx", "3xx", "4xx", "5xx"]);
  });
});

describe("limiter", () => {
  it("allows the window's allowance, then refuses with a wait, then resets", () => {
    const limiter = createLimiter({ max: 3, windowMs: 1000 });
    expect(limiter.hit("a", 0).ok).toBe(true);
    expect(limiter.hit("a", 100).ok).toBe(true);
    expect(limiter.hit("a", 200)).toMatchObject({ ok: true, remaining: 0 });
    const refused = limiter.hit("a", 300);
    expect(refused.ok).toBe(false);
    expect(refused.retryAfterSeconds).toBe(1);
    expect(limiter.hit("b", 300).ok).toBe(true);
    expect(limiter.hit("a", 1001).ok).toBe(true);
  });

  it("keeps memory bounded under a flood of distinct keys", () => {
    const limiter = createLimiter({ max: 1, windowMs: 60_000, maxKeys: 50 });
    for (let i = 0; i < 500; i += 1) limiter.hit(`k${i}`, i);
    expect(limiter.size()).toBeLessThanOrEqual(51);
  });

  it("keys on the first forwarded address", () => {
    expect(clientKey(new Headers({ "x-forwarded-for": "1.2.3.4, 10.0.0.1" }))).toBe("1.2.3.4");
    expect(clientKey(new Headers())).toBe("unknown");
  });
});

describe("secret rotation", () => {
  const current = "c".repeat(40);
  const previous = "p".repeat(40);

  it("accepts the current and the previous secret, and nothing else", () => {
    expect(matchesSecret(current, current, previous)).toBe(true);
    expect(matchesSecret(previous, current, previous)).toBe(true);
    expect(matchesSecret("z".repeat(40), current, previous)).toBe(false);
    expect(matchesSecret(previous, current)).toBe(false);
    expect(matchesSecret("", current, previous)).toBe(false);
    expect(matchesSecret(null, current, previous)).toBe(false);
    expect(matchesSecret(current, undefined, undefined)).toBe(false);
  });

  it("reads a bearer header", () => {
    expect(bearer("Bearer abc")).toBe("abc");
    expect(bearer("Basic abc")).toBe("");
    expect(bearer(null)).toBe("");
    expect(verificationSecrets(current, previous)).toEqual([current, previous]);
    expect(verificationSecrets(current, undefined)).toEqual([current]);
  });

  it("verifies a collab token signed with the previous secret, but signs with the current", () => {
    const claims = { userId: "u", noteId: "n", role: "edit" as const };
    const oldToken = signCollabToken(claims, previous);
    const newToken = signCollabToken(claims, current);
    expect(verifyCollabToken(oldToken, current)).toBeNull();
    expect(verifyCollabToken(oldToken, [current, previous])?.userId).toBe("u");
    expect(verifyCollabToken(newToken, [current, previous])?.userId).toBe("u");
    expect(verifyCollabToken(newToken, [previous])).toBeNull();
  });
});

describe("price table and cost", () => {
  it("matches the longest model prefix", () => {
    expect(priceFor("gemini-3.5-flash-lite-preview")).toEqual(priceFor("gemini-3.5-flash-lite"));
    expect(priceFor("gemini-3.5-flash")).not.toEqual(priceFor("gemini-3.5-flash-lite"));
    expect(priceFor("claude-sonnet-5-5")).toEqual({ input: 3, output: 15 });
  });

  it("estimates in dollars per million tokens, and says 'unpriced' for an unknown model", () => {
    expect(estimateCostUsd("claude-sonnet-5-5", 1_000_000, 1_000_000)).toBe(18);
    expect(estimateCostUsd("claude-haiku-4-5-20251001", 2000, 500)).toBeCloseTo(0.0045, 6);
    expect(estimateCostUsd("mock", 5000, 5000)).toBe(0);
    expect(estimateCostUsd("some-new-model", 1000, 1000)).toBeNull();
    expect(estimateCostUsd("claude-sonnet-5-5", null, undefined)).toBe(0);
  });
});

describe("monthly budget", () => {
  const now = new Date("2026-12-21T10:00:00Z");

  it("is off without a budget and for everyday features", () => {
    expect(
      evaluateBudget({ feature: "AGENT_RUN", spentUsd: 99, budgetUsd: undefined, now }).ok,
    ).toBe(true);
    expect(evaluateBudget({ feature: "CLASSIFY_INBOX", spentUsd: 99, budgetUsd: 1, now }).ok).toBe(
      true,
    );
    expect(isHeavyFeature("GENERATE_DIAGRAM")).toBe(true);
    expect(isHeavyFeature("EMBED")).toBe(false);
  });

  it("pauses heavy features at the budget, with a plain message naming the reset date", () => {
    expect(evaluateBudget({ feature: "AGENT_RUN", spentUsd: 0.99, budgetUsd: 1, now }).ok).toBe(
      true,
    );
    const over = evaluateBudget({ feature: "AGENT_RUN", spentUsd: 1, budgetUsd: 1, now });
    expect(over.ok).toBe(false);
    if (!over.ok) {
      expect(over.message).toContain("1 January");
      expect(over.message).not.toMatch(/\$|USD|token/i);
    }
  });

  it("resets on the first of the month, across the year end", () => {
    expect(monthStart(now).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(nextMonthStart(now).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
});

describe("operator rules", () => {
  it("lists only verified accounts on the list, ignoring case and spaces", () => {
    const list = ["owner@example.com"];
    expect(isOperator({ email: " Owner@Example.com ", emailVerified: true }, list)).toBe(true);
    expect(isOperator({ email: "owner@example.com", emailVerified: false }, list)).toBe(false);
    expect(isOperator({ email: "other@example.com", emailVerified: true }, list)).toBe(false);
    expect(isOperator({ email: "owner@example.com", emailVerified: true }, [])).toBe(false);
  });

  it("formats durations, money and shares", () => {
    expect(formatSeconds(null)).toBe("none waiting");
    expect(formatSeconds(0.2)).toBe("under 1 s");
    expect(formatSeconds(75)).toBe("1 min 15 s");
    expect(formatSeconds(7500)).toBe("2 h 5 min");
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(0.0042)).toBe("$0.0042");
    expect(formatUsd(12.345)).toBe("$12.35");
    expect(percent(1, 4)).toBe("25%");
    expect(percent(1, 0)).toBe("0%");
  });
});

describe("tracing config", () => {
  it("is off without an OTLP endpoint", () => {
    expect(tracingConfig({ NODE_ENV: "production" }).enabled).toBe(false);
  });
  it("samples 1% in production and everything elsewhere, unless told otherwise", () => {
    const base = { OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318" };
    expect(tracingConfig({ ...base, NODE_ENV: "production" })).toEqual({
      enabled: true,
      ratio: 0.01,
    });
    expect(tracingConfig({ ...base, NODE_ENV: "development" })).toEqual({
      enabled: true,
      ratio: 1,
    });
    expect(
      tracingConfig({ ...base, NODE_ENV: "production", OTEL_TRACES_SAMPLER_ARG: "0.5" }).ratio,
    ).toBe(0.5);
    expect(tracingConfig({ ...base, OTEL_TRACES_SAMPLER_ARG: "9" }).ratio).toBe(1);
    expect(
      tracingConfig({ ...base, OTEL_TRACES_SAMPLER_ARG: "nope", NODE_ENV: "production" }).ratio,
    ).toBe(0.01);
  });
});

describe("migration check", () => {
  it("reads the expected count from the journal that ships with the build, and is null when absent", async () => {
    // `health.ts` imports the database client, which needs the real environment, so load it lazily with a stub.
    vi.stubEnv("DATABASE_URL", "postgres://u:p@localhost:5432/x");
    vi.stubEnv("BETTER_AUTH_SECRET", "unit-test-secret-0123456789abcdef-0123");
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    const { expectedMigrations, migrationsReady } = await import("@/lib/observability/health");
    const root = await mkdtemp(path.join(os.tmpdir(), "journal-"));
    expect(await expectedMigrations(root)).toBeNull();
    await mkdir(path.join(root, "drizzle/migrations/meta"), { recursive: true });
    await writeFile(
      path.join(root, "drizzle/migrations/meta/_journal.json"),
      JSON.stringify({ entries: [{}, {}, {}] }),
    );
    expect(await expectedMigrations(root)).toBe(3);
    // Newer database under an older image is ready (rollback); an older database is not.
    expect(migrationsReady(3, 3)).toBe(true);
    expect(migrationsReady(5, 3)).toBe(true);
    expect(migrationsReady(2, 3)).toBe(false);
  });
});

describe("errors in logs", () => {
  it("never carry their message outside development, only class, short code, status and stack frames", async () => {
    const { describeError } = await import("@/lib/logger");
    const error = Object.assign(new Error("Unexpected token in note: ZQX-secret-text"), {
      code: "23505",
      status: 500,
    });
    const shown = JSON.stringify(describeError(error));
    expect(shown).not.toContain("ZQX-secret-text");
    expect(shown).toContain("23505");
    expect(shown).toContain("Error");
    // The stack's first line is the message; only the "at ..." frames are kept.
    expect(JSON.stringify(describeError(error).stack)).not.toContain("Unexpected token");
  });

  it("drops a code that is not a short machine code (it could be text), and follows the cause", async () => {
    const { describeError } = await import("@/lib/logger");
    const inner = new Error("inner secret");
    const error = Object.assign(new Error("outer", { cause: inner }), {
      code: "a long sentence a person wrote",
    });
    const shown = describeError(error);
    expect(shown.code).toBeUndefined();
    expect(JSON.stringify(shown)).not.toContain("inner secret");
    expect((shown.cause as { name: string }).name).toBe("Error");
  });

  it("keeps the message in development, where the log never leaves the machine", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const { describeError } = await import("@/lib/logger");
    expect(describeError(new Error("visible while developing")).message).toBe(
      "visible while developing",
    );
  });
});
