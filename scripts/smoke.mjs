// A smoke test for a deployed stack (V3 feature 13 §6, §11). Run it against staging after a deploy, and against
// production before promoting traffic. No sign-in, no data: it checks that the stack is up and wired.
//
//   node scripts/smoke.mjs https://staging.example.com [--metrics-token <token>] [--collab]
//
// Exit 0 when every check passes; otherwise 1, with each failure named.
const [base, ...rest] = process.argv.slice(2);
if (!base || !/^https?:\/\//.test(base)) {
  console.error("usage: node scripts/smoke.mjs <https://origin> [--metrics-token <token>] [--collab]");
  process.exit(2);
}
const origin = base.replace(/\/$/, "");
const flag = (name) => rest.includes(name);
const value = (name) => rest[rest.indexOf(name) + 1];

const failures = [];
const check = async (name, run) => {
  try {
    await run();
    console.log(`ok    ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL  ${name}: ${error instanceof Error ? error.message : error}`);
  }
};
const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};
const get = (path, init) => fetch(`${origin}${path}`, { redirect: "manual", ...init });

await check("liveness /api/health", async () => {
  const res = await get("/api/health");
  expect(res.status === 200, `status ${res.status}`);
});

await check("readiness /api/health/ready (database, migrations, services)", async () => {
  const res = await get("/api/health/ready");
  const body = await res.json();
  expect(res.status === 200, `status ${res.status}, checks ${JSON.stringify(body.checks)}`);
  expect(body.checks?.database === true, "database check missing or failing");
});

await check("landing page renders", async () => {
  const res = await get("/");
  expect(res.status === 200, `status ${res.status}`);
});

await check("sign-in page renders", async () => {
  const res = await get("/sign-in");
  expect(res.status === 200, `status ${res.status}`);
});

await check("a private page sends a signed-out visitor to sign in", async () => {
  const res = await get("/today");
  expect(res.status >= 300 && res.status < 400, `status ${res.status}`);
  expect((res.headers.get("location") ?? "").includes("/sign-in"), "no redirect to sign-in");
});

await check("every response carries a request id", async () => {
  const res = await get("/api/health");
  expect(/^[0-9a-f-]{36}$/i.test(res.headers.get("x-request-id") ?? ""), "x-request-id missing or not a UUID");
});

await check("security headers are present", async () => {
  const res = await get("/");
  expect(res.headers.get("x-content-type-options") === "nosniff", "x-content-type-options");
  expect((res.headers.get("content-security-policy") ?? "").includes("frame-ancestors 'none'"), "csp frame-ancestors");
  expect(res.headers.get("referrer-policy") !== null, "referrer-policy");
});

await check("the metrics endpoint is closed without a token", async () => {
  const res = await get("/api/metrics");
  expect([401, 404].includes(res.status), `status ${res.status} (expected 401 or 404)`);
});

if (value("--metrics-token")) {
  await check("the metrics endpoint answers to its token", async () => {
    const res = await get("/api/metrics", { headers: { authorization: `Bearer ${value("--metrics-token")}` } });
    expect(res.status === 200, `status ${res.status}`);
    expect((await res.text()).includes("dayboard_build_info"), "no dayboard_build_info metric");
  });
}

if (flag("--collab")) {
  await check("collaboration service internals are not reachable from outside", async () => {
    for (const path of ["/collab/metrics", "/collab/health", "/collab/internal/recheck"]) {
      const res = await get(path);
      expect(res.status === 404, `${path} answered ${res.status}`);
    }
  });
}

if (failures.length > 0) {
  console.error(`\nsmoke: ${failures.length} failed: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("\nsmoke: all checks passed");
