// Drill 1c: HTTP load (V3 feature 13 §7). Runs autocannon against a running Dayboard and checks p95 latency and errors.
//
//   pnpm drill:load -- --url http://localhost:3100 [--connections 50] [--duration 20] [--p95 400]
//
// Scope, honestly: this drives the endpoints that are plain HTTP (health, readiness, sign-in page, the share-link page and,
// with --cookie, the signed-in pages). Saving a note, adding a comment and triggering an automation are Server Actions or
// event-driven, so they are not callable as simple HTTP requests; they are covered by the integration tests, the queue
// drill and the WebSocket drill instead. Run it against staging, never production.
import autocannon from "autocannon";

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith("--"))
    .map((a) => a.slice(2).split("=")),
);
const base = (args.url ?? "http://localhost:3000").replace(/\/$/, "");
const connections = Number(args.connections ?? 50);
const duration = Number(args.duration ?? 20);
const p95Target = Number(args.p95 ?? 400);
const cookie = args.cookie ?? process.env.DRILL_COOKIE; // a signed-in session cookie, to also load the app pages

if (/dayboard\.app|prod/i.test(base) && process.env.DRILL_ALLOW_REMOTE !== "1") {
  console.error(
    `Refusing to load-test ${base}: it looks like production. Use staging, or set DRILL_ALLOW_REMOTE=1 if it is not.`,
  );
  process.exit(2);
}

const targets = [
  { name: "liveness /api/health", path: "/api/health" },
  { name: "readiness /api/health/ready", path: "/api/health/ready" },
  { name: "sign-in page /sign-in", path: "/sign-in" },
  ...(cookie
    ? [
        { name: "Today /today (signed in)", path: "/today", headers: { cookie } },
        { name: "Notes /notes (signed in)", path: "/notes", headers: { cookie } },
        { name: "Search /search?q=a (signed in)", path: "/search?q=a", headers: { cookie } },
      ]
    : []),
];

const rows = [];
for (const t of targets) {
  const r = await autocannon({
    url: base + t.path,
    connections,
    duration,
    headers: t.headers ?? {},
    timeout: 15,
  });
  const bad = r.non2xx + r.errors + r.timeouts;
  rows.push({
    ...t,
    p50: r.latency.p50,
    p95: r.latency.p97_5 /* autocannon has no p95; p97.5 is the closest and stricter */,
    p99: r.latency.p99,
    rps: r.requests.average,
    bad,
    total: r.requests.total,
  });
}

console.log(`\n${connections} connections, ${duration} s each, against ${base}\n`);
console.log(
  "endpoint".padEnd(38),
  "req/s".padStart(8),
  "p50".padStart(7),
  "p97.5".padStart(7),
  "p99".padStart(7),
  "bad".padStart(6),
);
let failed = false;
for (const r of rows) {
  const slow = r.p95 > p95Target;
  const errs = r.bad / Math.max(r.total, 1) > 0.001;
  if (slow || errs) failed = true;
  console.log(
    r.name.padEnd(38),
    String(Math.round(r.rps)).padStart(8),
    `${r.p50}ms`.padStart(7),
    `${r.p95}ms`.padStart(7),
    `${r.p99}ms`.padStart(7),
    String(r.bad).padStart(6),
    slow ? " SLOW" : "",
    errs ? " ERRORS" : "",
  );
}
console.log(
  `\n${failed ? "FAIL" : "ok  "} p97.5 under ${p95Target} ms and fewer than 0.1% bad responses on every endpoint`,
);
process.exit(failed ? 1 : 0);
