import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { findUser, insertNote, insertTask, notesOf } from "./db";
import { signUp } from "./helpers";

// V3 feature 09 §8 (E2E): give the agent a goal, watch the timeline, review and approve what it proposes, and see that nothing
// changes before that. The AI provider is the mock; the same path serves an outside tool over MCP with a token.

test.use({ viewport: { width: 1440, height: 900 } });

async function newUser(page: Page) {
  const account = await signUp(page);
  return (await findUser(account.email))!;
}

async function startRun(page: Page, goal: string) {
  await page.goto("/assistant?mode=run");
  await page.getByPlaceholder("Describe the goal in your own words").fill(goal);
  await page.getByRole("button", { name: "Start" }).click();
}

test("a goal becomes a timeline and a proposal that changes nothing until approved", async ({
  page,
}) => {
  const user = await newUser(page);
  await insertNote(user.id, {
    title: "Friday client meeting notes",
    text: "friday agenda: pricing",
  });
  await insertTask(user.id, { title: "Send friday agenda" });
  const before = (await notesOf(user.id)).length;

  await startRun(page, "Prepare my Friday review");
  const card = page.getByRole("region", { name: /wants to|Proposal/i }).first();
  await expect(page.getByRole("button", { name: "Approve" }).first()).toBeVisible({
    timeout: 30_000,
  });
  expect((await notesOf(user.id)).length).toBe(before);

  await page.getByRole("button", { name: "Review" }).first().click();
  await expect(page.getByRole("list", { name: "What would change" })).toBeVisible();
  await page
    .getByRole("button", { name: /^Approve/ })
    .first()
    .click();
  await expect
    .poll(async () => (await notesOf(user.id)).length, { timeout: 30_000 })
    .toBe(before + 1);
  void card;
});

test("rejecting a proposal leaves the workspace as it was", async ({ page }) => {
  const user = await newUser(page);
  await insertTask(user.id, { title: "Send friday agenda" });
  const before = (await notesOf(user.id)).length;
  await startRun(page, "Prepare my Friday review");
  await expect(page.getByRole("button", { name: "Reject" }).first()).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole("button", { name: "Reject" }).first().click();
  await expect(page.getByRole("button", { name: "Reject" })).toHaveCount(0);
  expect((await notesOf(user.id)).length).toBe(before);
});

test("the assistant page has no accessibility violations in light and dark", async ({ page }) => {
  await newUser(page);
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/assistant?mode=run");
    await expect(page.getByPlaceholder("Describe the goal in your own words")).toBeVisible();
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  }
});

test("an outside tool with a token can read and propose, and nothing applies until approval", async ({
  page,
}) => {
  const user = await newUser(page);
  await insertTask(user.id, { title: "Existing task" });

  await page.goto("/settings/ai");
  await page.goto("/settings/connections");
  await page.getByRole("switch", { name: "Allow other AI tools to use Dayboard" }).click();
  await page.getByLabel("Name").fill("E2E tool");
  await page.getByRole("button", { name: "Make token" }).click();
  const secret = (await page.getByTestId("mcp-secret").locator("code").innerText()).trim();
  expect(secret).toMatch(/^dbk_/);
  await page.reload();
  await expect(page.getByTestId("mcp-secret")).toHaveCount(0);
  await expect(page.getByTestId("mcp-tokens")).toContainText("E2E tool");

  const headers = { authorization: `Bearer ${secret}` };
  const rpc = async (method: string, params?: unknown) =>
    (
      await page.request.post("/api/mcp", {
        headers,
        data: { jsonrpc: "2.0", id: 1, method, params },
      })
    ).json();
  expect(
    (
      await page.request.post("/api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "ping" } })
    ).status(),
  ).toBe(401);
  const tools = await rpc("tools/list");
  expect(tools.result.tools.map((t: { name: string }) => t.name)).toContain("stageCreateNote");
  const staged = await rpc("tools/call", {
    name: "stageCreateNote",
    arguments: { title: "From an outside tool", text: "Hello" },
  });
  expect(JSON.parse(staged.result.content[0].text).status).toBe("WAITING_APPROVAL");
  expect((await notesOf(user.id)).some((n) => n.title === "From an outside tool")).toBe(false);

  await page.goto("/automations?tab=approvals");
  await expect(page.getByText(/From Claude|From an AI tool|From /).first()).toBeVisible();
  await page
    .getByRole("button", { name: /^Approve/ })
    .first()
    .click();
  await expect
    .poll(
      async () => (await notesOf(user.id)).filter((n) => n.title === "From an outside tool").length,
      { timeout: 30_000 },
    )
    .toBe(1);

  await page.goto("/settings/connections");
  await page.getByRole("button", { name: "Revoke E2E tool" }).click();
  await expect
    .poll(async () =>
      (
        await page.request.post("/api/mcp", {
          headers,
          data: { jsonrpc: "2.0", id: 2, method: "ping" },
        })
      ).status(),
    )
    .toBe(401);
});
