// Drill 3: queue behaviour (V3 feature 13 §7). Run against a local or staging database:
//
//   DATABASE_URL=postgres://localhost:5433/dayboard_test pnpm drill:queue
//
// It queues 300 short jobs and runs TWO workers at once. Part-way through, a third "worker" claims five jobs, starts them
// and dies without finishing (the lock is then made to look expired, as it would be two minutes later). It checks:
//   - nothing is lost: every job ends SUCCEEDED
//   - nothing runs in two places at once: no job is ever active in two workers together
//   - nothing finishes twice: each job's handler completes exactly once
//   - the interrupted five run again after the reaper returns them (at-least-once: a start twice, a finish once)
// It prints the drain rate. Exit 0 only when every check holds.
import { hostname } from "node:os";
import { z } from "zod";
import { percentile, requireDrillDatabase } from "./guard";

requireDrillDatabase();
process.env.BETTER_AUTH_SECRET ??= "drill-only-secret-0123456789abcdef-0123456789";
process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
process.env.NEXT_PUBLIC_APP_URL ??= "http://localhost:3000";

const { db, sql } = await import("@/db/client");
const { jobs } = await import("@/db/schema");
const { eq, inArray } = await import("drizzle-orm");
const { enqueue } = await import("@/lib/jobs/enqueue");
const { registerHandler } = await import("@/lib/jobs/registry");
const { claimJobs, reapStaleLocks } = await import("@/lib/jobs/claim");
const { createWorker } = await import("@/lib/jobs/worker-loop");
const { uuidv7 } = await import("@/lib/ids");

const TYPE = "drill.queue";
const TOTAL = 300;
const CRASHED = 5;

const started = new Map<string, number>();
const finished = new Map<string, number>();
const active = new Map<string, string>(); // job id -> worker that is running it right now
let overlaps = 0;
const durations: number[] = [];

registerHandler({
  type: TYPE,
  queue: "default",
  schema: z.object({ n: z.number() }),
  async run(ctx) {
    const running = active.get(ctx.id);
    if (running) overlaps += 1;
    active.set(ctx.id, "w");
    started.set(ctx.id, (started.get(ctx.id) ?? 0) + 1);
    const t0 = Date.now();
    await new Promise((r) => setTimeout(r, 20));
    durations.push(Date.now() - t0);
    finished.set(ctx.id, (finished.get(ctx.id) ?? 0) + 1);
    active.delete(ctx.id);
  },
});

const run = uuidv7();
const ids: string[] = [];
for (let n = 0; n < TOTAL; n += 1) {
  ids.push(await enqueue(db, { type: TYPE, payload: { n }, dedupeKey: `drill:${run}:${n}` }));
}

const config = {
  concurrency: 4,
  queues: ["default" as const],
  pollMs: 200,
  version: "drill",
  hostname: hostname(),
};
const a = createWorker({ ...config, workerId: `drill-a-${run}`, reaperMs: 500 });
const b = createWorker({ ...config, workerId: `drill-b-${run}`, reaperMs: 500 });

// The "worker that dies": claims five jobs, starts them (counted), never finishes, and its lock is made to look expired.
const crashedWorker = `drill-crashed-${run}`;
const taken = await claimJobs(crashedWorker, ["default"], CRASHED);
for (const job of taken) started.set(job.id, (started.get(job.id) ?? 0) + 1);
await db
  .update(jobs)
  .set({ lockedUntil: new Date(Date.now() - 1000) })
  .where(
    inArray(
      jobs.id,
      taken.map((j) => j.id),
    ),
  );

const t0 = Date.now();
await a.start();
await b.start();

const deadline = Date.now() + 120_000;
let done = 0;
while (Date.now() < deadline) {
  const rows = await db.select({ status: jobs.status }).from(jobs).where(inArray(jobs.id, ids));
  done = rows.filter((r) => r.status === "SUCCEEDED").length;
  if (done === TOTAL) break;
  await new Promise((r) => setTimeout(r, 200));
}
const elapsed = (Date.now() - t0) / 1000;
await a.stop();
await b.stop();
await reapStaleLocks();

const rows = await db.select().from(jobs).where(inArray(jobs.id, ids));
const byStatus = rows.reduce<Record<string, number>>(
  (m, r) => ((m[r.status] = (m[r.status] ?? 0) + 1), m),
  {},
);
const finishedTwice = [...finished.values()].filter((n) => n > 1).length;
const missing = ids.filter((id) => (finished.get(id) ?? 0) === 0).length;
const reran = taken.filter(
  (j) => (started.get(j.id) ?? 0) === 2 && (finished.get(j.id) ?? 0) === 1,
).length;

const checks: [string, boolean][] = [
  [
    `nothing lost (all ${TOTAL} SUCCEEDED; got ${JSON.stringify(byStatus)})`,
    byStatus.SUCCEEDED === TOTAL,
  ],
  [`nothing runs in two places at once (overlaps: ${overlaps})`, overlaps === 0],
  [`nothing finishes twice (finished more than once: ${finishedTwice})`, finishedTwice === 0],
  [`every job finished (never finished: ${missing})`, missing === 0],
  [
    `the ${CRASHED} interrupted jobs ran again, finishing once (${reran} of ${CRASHED})`,
    reran === CRASHED,
  ],
];

durations.sort((x, y) => x - y);
console.log(
  `drained ${TOTAL} jobs in ${elapsed.toFixed(1)} s with 2 workers x 4 slots (${(TOTAL / elapsed).toFixed(0)} jobs/s)`,
);
console.log(
  `handler time: p50 ${percentile(durations, 50)} ms, p95 ${percentile(durations, 95)} ms`,
);
for (const [name, ok] of checks) console.log(`${ok ? "ok  " : "FAIL"} ${name}`);

await db.delete(jobs).where(eq(jobs.type, TYPE));
await sql.end();
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
