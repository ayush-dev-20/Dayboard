import AxeBuilder from "@axe-core/playwright";
import { test, expect } from "./fixtures";
import { findUser } from "./db";
import { newDevice, signIn, signUp, uniqueEmail } from "./helpers";

// V3 feature 13 §5: the operator page. playwright.config.ts lists ADMIN_EMAIL in ADMIN_EMAILS for the test server.

const ADMIN_EMAIL = "operator-e2e@example.com";
const METRICS = { authorization: "Bearer e2e-metrics-token-0123456789abcdefghij" };

test("a person who is not an operator gets a plain not-found page", async ({ browser }) => {
  const context = await newDevice(browser);
  const page = await context.newPage();
  await signUp(page, { email: uniqueEmail("plain") });
  // The app layout has already started streaming when the page asks for "not found", so the status line may say 200;
  // what matters is that the page shows the not-found screen and none of the operator content.
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "We couldn't find that" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Operator" })).toHaveCount(0);
  await expect(page.getByText("Jobs and events")).toHaveCount(0);
  await context.close();
});

test("a signed-out visitor is sent to sign in, not shown the page", async ({ page }) => {
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/sign-in/);
});

test("an operator sees the sections, with no content, in light and dark", async ({ browser }) => {
  const context = await newDevice(browser);
  const page = await context.newPage();
  // The operator's address is fixed (it is in the server's ADMIN_EMAILS), and the test database keeps its rows between runs.
  if (await findUser(ADMIN_EMAIL)) {
    await signIn(page, ADMIN_EMAIL);
    await expect(page).toHaveURL(/\/today/);
  } else await signUp(page, { email: ADMIN_EMAIL, name: "Operator Person" });
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "Operator" })).toBeVisible();
  for (const name of [
    "Health",
    "Jobs and events",
    "Collaboration",
    "Automations and agents (last day)",
    "AI (last day)",
    "Storage and accounts",
    "Build",
  ]) {
    await expect(page.getByRole("heading", { name })).toBeVisible();
  }

  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.reload();
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    const serious = results.violations.filter(
      (v) => v.impact === "serious" || v.impact === "critical",
    );
    expect(
      serious.map((v) => v.id),
      `axe (${scheme})`,
    ).toEqual([]);
  }
  await context.close();
});

test("the metrics endpoint is closed without its token and open with it", async ({ request }) => {
  expect((await request.get("/api/metrics")).status()).toBe(401);
  const ok = await request.get("/api/metrics", { headers: METRICS });
  expect(ok.status()).toBe(200);
  const text = await ok.text();
  expect(text).toContain("dayboard_build_info");
  expect(text).not.toMatch(/@example\.com/);
});

test("health endpoints answer, and every response carries a request id and the security headers", async ({
  request,
}) => {
  const live = await request.get("/api/health");
  expect(live.status()).toBe(200);
  expect(live.headers()["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  expect(live.headers()["x-content-type-options"]).toBe("nosniff");
  const ready = await request.get("/api/health/ready");
  expect(ready.status()).toBe(200);
  expect((await ready.json()).status).toBe("ready");
});
