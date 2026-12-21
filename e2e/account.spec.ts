import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Browser, type Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { test } from "./fixtures";
import { findUser, makeDeletionDue, rowCountsFor } from "./db";
import { alertIn, newDevice, signIn, signUp } from "./helpers";

// V3 feature 12: the account and device center, with two real browsers where it takes two.

const TICK = { authorization: "Bearer e2e-tick-secret-0123456789abcdefghijkl" };

async function newUser(browser: Browser) {
  const context = await newDevice(browser);
  const page = await context.newPage();
  const account = await signUp(page);
  const user = (await findUser(account.email))!;
  return { context, page, account, user };
}

async function secondDevice(browser: Browser, email: string) {
  const context = await newDevice(browser);
  const page = await context.newPage();
  await signIn(page, email);
  await expect(page).toHaveURL(/\/today/);
  return { context, page };
}

const deviceId = (page: Page) =>
  page.evaluate(() => localStorage.getItem("dayboard.push-device") ?? "");

const devices = (page: Page) =>
  page.locator("section").filter({ has: page.getByRole("heading", { name: "Devices" }) });

/** Waits until a browser has told the server which device it is. */
async function registered(page: Page) {
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("dayboard:device-registered")))
    .not.toBeNull();
}

test("a second browser shows up as a device, can be renamed and signed out", async ({
  browser,
}) => {
  const a = await newUser(browser);
  const b = await secondDevice(browser, a.account.email);
  await registered(b.page);

  await a.page.goto("/settings/account");
  const section = devices(a.page);
  await expect(section.locator("li")).toHaveCount(2);
  await expect(section.getByText("· This device")).toBeVisible();

  const other = section.locator("li").filter({ hasNotText: "This device" });
  await other.getByRole("button", { name: /^Rename / }).click();
  await section.getByRole("textbox", { name: "Device name" }).fill("Kitchen laptop");
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByText("Kitchen laptop")).toBeVisible();

  await section.getByRole("button", { name: "Sign out Kitchen laptop" }).click();
  await expect(section.getByText("· Signed out")).toBeVisible();
  await b.page.goto("/tasks");
  await expect(b.page).toHaveURL(/\/sign-in/);

  const activity = a.page
    .locator("section")
    .filter({ has: a.page.getByRole("heading", { name: "Recent security activity" }) });
  await expect(activity.getByText("Signed in").first()).toBeVisible();
  await expect(activity.getByText("A device was signed out")).toBeVisible();
  // No address in full, and no user-agent string.
  await expect(activity).not.toContainText("Mozilla");
  await a.context.close();
  await b.context.close();
});

test("a removed device starts again as a new one", async ({ browser }) => {
  const a = await newUser(browser);
  const b = await secondDevice(browser, a.account.email);
  await registered(b.page);
  const before = await deviceId(b.page);

  await a.page.goto("/settings/account");
  const section = devices(a.page);
  await section
    .locator("li")
    .filter({ hasNotText: "This device" })
    .getByRole("button", { name: /^Remove / })
    .click();
  await a.page.getByRole("dialog").getByRole("button", { name: "Remove device" }).click();
  await expect(section.locator("li")).toHaveCount(1);

  await signIn(b.page, a.account.email);
  // The page clears its copy and reloads: reading it can land in the middle of that.
  await expect
    .poll(async () => (await deviceId(b.page).catch(() => before)) || before, { timeout: 15_000 })
    .not.toBe(before);
  // And it is listed again, as the new device.
  await expect(async () => {
    await a.page.reload();
    await expect(section.locator("li")).toHaveCount(2, { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await a.context.close();
  await b.context.close();
});

test("the data export is made and downloads as a ZIP of the person's things", async ({
  browser,
}) => {
  const a = await newUser(browser);
  await a.page.goto("/settings/account");
  await a.page.getByRole("button", { name: "Export my data" }).click();
  const link = a.page.getByRole("link", { name: "Download" });
  await expect(link).toBeVisible({ timeout: 30_000 });
  await expect(a.page.getByRole("button", { name: "Export my data" })).toHaveCount(0);

  const downloading = a.page.waitForEvent("download");
  await link.click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^dayboard-export-\d{4}-\d{2}-\d{2}\.zip$/);
  const entries = unzipSync(await readFile(await download.path()));
  expect(Object.keys(entries)).toEqual(expect.arrayContaining(["README.txt", "account.json"]));
  expect(strFromU8(entries["account.json"]!)).toContain(a.account.email);

  // Another person cannot use the same address.
  const other = await newUser(browser);
  const href = (await link.getAttribute("href"))!;
  expect((await other.page.request.get(href, { maxRedirects: 0 })).status()).toBe(404);
  await a.context.close();
  await other.context.close();
});

test("a deletion can be cancelled, and otherwise removes the account when it is due", async ({
  browser,
}) => {
  const a = await newUser(browser);
  const ask = async () => {
    await a.page.goto("/settings/account");
    await a.page.getByRole("button", { name: "Delete account" }).click();
    await a.page.getByLabel("Type DELETE to confirm").fill("DELETE");
    await a.page.getByRole("button", { name: "Delete my account" }).click();
    await expect(a.page).toHaveURL(/\/sign-in\?deletion=scheduled/);
  };

  await ask();
  await signIn(a.page, a.account.email);
  const banner = a.page.getByRole("region", { name: "Account deletion" });
  await expect(banner).toBeVisible();
  await banner.getByRole("button", { name: "Cancel deletion" }).click();
  await expect(banner).toHaveCount(0);

  await ask();
  await makeDeletionDue(a.user.id);
  await expect
    .poll(
      async () => {
        await a.page.request.post("/api/jobs/tick", { headers: TICK });
        return (await rowCountsFor(a.user.id)).users;
      },
      { timeout: 45_000 },
    )
    .toBe(0);

  await signIn(a.page, a.account.email);
  await expect(alertIn(a.page)).toHaveText("Email or password is incorrect.");
  await a.context.close();
});

test("the Account page has no accessibility violations in light and dark, and fits at 360 px", async ({
  browser,
}) => {
  const a = await newUser(browser);
  for (const colorScheme of ["light", "dark"] as const) {
    await a.page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await a.page.goto("/settings/account");
    await expect(a.page.getByRole("heading", { name: "Devices" })).toBeVisible();
    const results = await new AxeBuilder({ page: a.page }).analyze();
    expect(results.violations).toEqual([]);
  }
  await a.page.setViewportSize({ width: 360, height: 740 });
  await a.page.goto("/settings/account");
  await expect(a.page.getByRole("heading", { name: "Devices" })).toBeVisible();
  expect(
    await a.page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await a.context.close();
});
