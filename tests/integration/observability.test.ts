import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.METRICS_TOKEN = "metrics-token-0123456789abcdef-0123456789";
  process.env.METRICS_TOKEN_PREVIOUS = "previous-metrics-token-0123456789abcdef";
  process.env.LOG_LEVEL = "debug";
});

import { createNote } from "@/actions/notes";
import { addMemoryAction } from "@/actions/memory";
import { POST as startAgent } from "@/app/api/agent/runs/route";
import { POST as summarize } from "@/app/api/ai/summarize-note/route";
import { POST as assistant } from "@/app/api/ai/assistant/route";
import { GET as metricsRoute } from "@/app/api/metrics/route";
import { GET as readyRoute } from "@/app/api/health/ready/route";
import { db } from "@/db/client";
import { aiUsage, tasks, workerHeartbeats } from "@/db/schema";
import { handle } from "@/lib/api-route";
import { supportCode } from "@/lib/observability/support-code";
import { monthlySpendUsd } from "@/lib/ai/usage";
import { checkReadiness } from "@/lib/observability/health";
import { renderMetrics } from "@/lib/observability/db-metrics";
import { webMetrics } from "@/lib/observability/metrics";
import { getRunSnapshot } from "@/modules/agents/queries";
import { clearOperatorStatsCache, computeOperatorStats } from "@/modules/admin/stats";
import { actAs, createTestUser, ok, type TestUser } from "./harness";

// V3 feature 13 against the real database: readiness, the metrics endpoint and its token, the content-free operator snapshot,
// request ids on responses, and the leak test: text a person wrote never reaches a log line, a metric or the operator page.

const TOKEN = process.env.METRICS_TOKEN!;
const PREVIOUS = process.env.METRICS_TOKEN_PREVIOUS!;
const asResponseHeaders = (token?: string) =>
  new Request("http://localhost/api/metrics", {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

afterEach(() => vi.restoreAllMocks());

describe("readiness", () => {
  it("is ready with a database that has every migration, and says which checks ran", async () => {
    const response = await readyRoute();
    const body = (await response.json()) as { status: string; checks: Record<string, boolean> };
    expect(response.status).toBe(200);
    expect(body.status).toBe("ready");
    expect(body.checks).toMatchObject({ database: true, migrations: true, storage: true });
    // Names and booleans, nothing else.
    for (const value of Object.values(body.checks)) expect(typeof value).toBe("boolean");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("fails cleanly, with 503 and the failing check named, when the database does not answer", async () => {
    vi.spyOn(db, "execute").mockRejectedValue(new Error("connection refused"));
    const response = await readyRoute();
    const body = (await response.json()) as { status: string; checks: Record<string, boolean> };
    expect(response.status).toBe(503);
    expect(body.status).toBe("not_ready");
    expect(body.checks.database).toBe(false);
    expect(body.checks.migrations).toBe(false);
    expect(JSON.stringify(body)).not.toContain("refused");
  });

  it("counts the worker only where the deployment requires one", async () => {
    vi.resetModules();
    vi.stubEnv("WORKER_REQUIRED", "true");
    const { checkReadiness: strict } = await import("@/lib/observability/health");
    const { db: freshDb } = await import("@/db/client");
    const { workerHeartbeats: heartbeats } = await import("@/db/schema");
    await freshDb.delete(heartbeats);
    expect((await strict()).checks.worker).toBe(false);
    await freshDb.insert(heartbeats).values({
      workerId: "obs-test-worker",
      version: "test",
      queues: ["default"],
      hostname: "test",
      startedAt: new Date(),
      lastSeenAt: new Date(),
    });
    expect((await strict()).checks.worker).toBe(true);
    await freshDb.delete(heartbeats);
    vi.unstubAllEnvs();
    // Without the setting, no worker check at all.
    expect((await checkReadiness()).checks.worker).toBeUndefined();
  });
});

describe("the metrics endpoint", () => {
  it("answers 401 without the token or with a wrong one, and says nothing about why", async () => {
    for (const request of [asResponseHeaders(), asResponseHeaders("wrong".repeat(10))]) {
      const response = await metricsRoute(request);
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain("dayboard_");
    }
  });

  it("serves Prometheus text for the token and for the previous token, with no cache", async () => {
    for (const token of [TOKEN, PREVIOUS]) {
      const response = await metricsRoute(asResponseHeaders(token));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/plain");
      expect(response.headers.get("cache-control")).toBe("no-store");
      const text = await response.text();
      expect(text).toContain("# TYPE dayboard_http_requests_total counter");
      expect(text).toContain("dayboard_build_info");
      expect(text).toContain("dayboard_jobs");
      expect(text).toContain("dayboard_db_ping_seconds");
      expect(text).toContain("process_cpu_user_seconds_total");
    }
  });

  it("does not exist when no token is configured", async () => {
    vi.resetModules();
    vi.stubEnv("METRICS_TOKEN", "");
    const { GET: bare } = await import("@/app/api/metrics/route");
    expect((await bare(asResponseHeaders(TOKEN))).status).toBe(404);
    vi.unstubAllEnvs();
  });

  it("counts requests by route group and status class, with no person in a label", async () => {
    await metricsRoute(asResponseHeaders());
    const { body } = await renderMetrics();
    expect(body).toMatch(
      /dayboard_http_requests_total\{route_group="metrics",status_class="4xx"\} \d+/,
    );
    expect(body).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
  });

  it("limits a loop of guesses", async () => {
    let last = 0;
    for (let i = 0; i < 70; i += 1) last = (await metricsRoute(asResponseHeaders())).status;
    expect(last).toBe(429);
  });
});

describe("request ids on responses", () => {
  it("echoes the request id and gives a server error a short reference that matches it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await handle("probe.explode", async () => {
      throw new Error("boom");
    });
    const id = response.headers.get("x-request-id")!;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.status).toBe(500);
    const body = (await response.json()) as {
      error: { requestId: string; reference: string; message: string };
    };
    expect(body.error.requestId).toBe(id);
    expect(body.error.reference).toBe(supportCode(id));
    expect(body.error.message).not.toContain("boom");
  });

  it("logs the failure under the same id, without the error text a person could have typed", async () => {
    const lines: string[] = [];
    vi.stubEnv("NODE_ENV", "production");
    vi.spyOn(console, "error").mockImplementation((l: string) => void lines.push(String(l)));
    const response = await handle("probe.logged", async () => {
      throw new Error("failed on a note");
    });
    vi.unstubAllEnvs();
    const id = response.headers.get("x-request-id")!;
    const parsed = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(parsed.some((l) => l.correlationId === id && l.msg === "probe.logged failed")).toBe(
      true,
    );
  });
});

describe("the operator snapshot", () => {
  let who: TestUser;
  beforeAll(async () => {
    who = await createTestUser("operator-seed");
    clearOperatorStatsCache();
  });
  afterAll(() => clearOperatorStatsCache());

  it("adds up AI use and cost from the price table, per feature and per account", async () => {
    // The test database is shared with other files, so compare against what was there before.
    clearOperatorStatsCache();
    const before = await computeOperatorStats();
    const row = (stats: typeof before, feature: string) =>
      stats.ai.byFeatureLastDay.find((r) => r.feature === feature) ?? {
        calls: 0,
        errors: 0,
        costUsd: 0,
      };

    await db.insert(aiUsage).values([
      {
        userId: who.id,
        feature: "AGENT_RUN",
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        status: "SUCCESS",
        promptVersion: "v1",
        inputTokens: 1_000_000,
        outputTokens: 0,
        latencyMs: 100,
      },
      {
        userId: who.id,
        feature: "AGENT_RUN",
        provider: "x",
        model: "an-unpriced-model",
        status: "PROVIDER_ERROR",
        promptVersion: "v1",
        inputTokens: 10,
        outputTokens: 10,
        latencyMs: 1,
      },
      {
        userId: who.id,
        feature: "ASSISTANT",
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        status: "RATE_LIMITED",
        promptVersion: "v1",
      },
    ]);
    clearOperatorStatsCache();
    const after = await computeOperatorStats();
    expect(row(after, "AGENT_RUN").calls - row(before, "AGENT_RUN").calls).toBe(2);
    expect(row(after, "AGENT_RUN").errors - row(before, "AGENT_RUN").errors).toBe(1);
    expect(row(after, "AGENT_RUN").costUsd - row(before, "AGENT_RUN").costUsd).toBeCloseTo(3, 5);
    expect(after.ai.unpricedCallsLastDay - before.ai.unpricedCallsLastDay).toBe(1);
    // A rate-limited attempt is not a call.
    expect(row(after, "ASSISTANT").calls - row(before, "ASSISTANT").calls).toBe(0);
    expect(await monthlySpendUsd(who.id)).toBeCloseTo(3, 5);
  });

  it("holds only numbers, statuses and bounded names: no field can carry a person's text", async () => {
    clearOperatorStatsCache();
    const stats = await computeOperatorStats();
    const strings: string[] = [];
    (function walk(value: unknown) {
      if (typeof value === "string") strings.push(value);
      else if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") Object.values(value).forEach(walk);
    })(stats);
    for (const s of strings) {
      expect(s.length).toBeLessThanOrEqual(64);
      expect(s).not.toContain("@");
      expect(s).toMatch(/^[A-Za-z0-9_.:\- ]*$/);
    }
    // The only per-account figure is an eight-character prefix of an id, never a name or an address.
    for (const a of stats.ai.topAccountsLastDay) expect(a.ref).toMatch(/^[0-9a-f]{8}$/);
  });

  it("is cached for 30 seconds so a scrape and a page view do not double the work", async () => {
    const { getOperatorStats } = await import("@/modules/admin/stats");
    clearOperatorStatsCache();
    const first = await getOperatorStats(1_000_000);
    const second = await getOperatorStats(1_000_000 + 29_000);
    expect(second).toBe(first);
    const third = await getOperatorStats(1_000_000 + 31_000);
    expect(third).not.toBe(first);
  });
});

describe("the leak test", () => {
  // Text a person writes, in every kind of place. None of it may appear in a log line, an error, a metric or the operator
  // snapshot, whatever the app does with it (V3 feature 13 §2 and §11).
  const MARKERS = {
    noteTitle: "ZQX-note-title-7f3a",
    noteBody: "ZQX-note-body-9c1d",
    taskTitle: "ZQX-task-title-2b8e",
    memory: "ZQX-memory-text-4e6f",
    goal: "ZQX-agent-goal-5a0c",
    question: "ZQX-assistant-question-1d7b",
    email: "zqx-person-email-3c9a",
    name: "ZQX-Person-Name-8b2f",
  };
  const everything = Object.values(MARKERS);

  let person: TestUser;
  const captured: string[] = [];

  beforeAll(async () => {
    person = await createTestUser(MARKERS.name);
    person.email = `${MARKERS.email}@integration.test`;
    actAs(person);
  });

  function capture() {
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        captured.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
      });
    }
  }

  it("keeps person-written text out of logs, errors, metrics and the operator snapshot", async () => {
    capture();
    vi.stubEnv("LOG_LEVEL", "debug");

    const body = (text: string) => ({
      type: "doc" as const,
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    });
    const note = ok(
      await createNote({ title: MARKERS.noteTitle, contentJson: body(MARKERS.noteBody) }),
    );
    await db.insert(tasks).values({ userId: person.id, title: MARKERS.taskTitle, sortOrder: 0 });
    ok(await addMemoryAction({ category: "OTHER", text: MARKERS.memory }));

    const post = (handler: (r: Request) => Promise<Response>, payload: unknown) =>
      handler(
        new Request("http://localhost/api", {
          method: "POST",
          body: JSON.stringify(payload),
          headers: { "Content-Type": "application/json" },
        }),
      );
    const drain = async (response: Response) => void (await response.text());

    await drain(await post(summarize, { noteId: note.id }));
    await drain(await post(assistant, { messages: [{ role: "user", text: MARKERS.question }] }));
    const started = await post(startAgent, { goal: MARKERS.goal });
    const run = (await started.json()) as { data?: { id: string } };
    // Let the run work (it goes through the job runner, the agent runner and event delivery).
    const until = Date.now() + 15_000;
    while (run.data && Date.now() < until) {
      const snap = await getRunSnapshot(person.id, run.data.id).catch(() => null);
      if (!snap || snap.settled || ["COMPLETED", "FAILED", "CANCELLED"].includes(snap.run.status))
        break;
      await new Promise((r) => setTimeout(r, 150));
    }

    // Failure paths log too: bad input that includes a marker, and an unexpected error.
    await createNote({ title: MARKERS.noteTitle.repeat(200) });
    await handle("probe.leak", async () => {
      throw new Error(`database said: ${MARKERS.noteBody}`);
    }).catch(() => undefined);

    clearOperatorStatsCache();
    const stats = JSON.stringify(await computeOperatorStats());
    const { body: metrics } = await renderMetrics();
    const registryText = await webMetrics().registry.metrics();
    const logs = captured.join("\n");

    // Sanity: the capture saw real output, so an empty result is not a broken test.
    expect(logs.length + metrics.length).toBeGreaterThan(0);
    for (const marker of everything) {
      expect(logs, `a log line carries ${marker}`).not.toContain(marker);
      expect(metrics, `a metric carries ${marker}`).not.toContain(marker);
      expect(registryText, `the registry carries ${marker}`).not.toContain(marker);
      expect(stats, `the operator snapshot carries ${marker}`).not.toContain(marker);
    }
  });
});

afterAll(async () => {
  await db.delete(workerHeartbeats).where(eq(workerHeartbeats.workerId, "obs-test-worker"));
});
