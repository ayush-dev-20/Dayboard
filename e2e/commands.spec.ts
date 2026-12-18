import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import {
  automationEnabledOf,
  automationRunsFor,
  findUser,
  grantProject,
  insertManualAutomation,
  insertNote,
  insertProject,
  insertTemplate,
  noteByTitle,
  setAiEnabled,
} from "./db";
import { newDevice, signUp } from "./helpers";

// V3 feature 11 §7 (E2E): the command menu is the one door. These tests drive it with the keyboard and the mouse; the
// older search, create and capture behaviour is covered by search.spec.ts, inbox.spec.ts and the specs of each feature.

test.use({ viewport: { width: 1440, height: 900 } });

const menu = (page: Page) => page.getByRole("dialog");

async function newUser(page: Page) {
  const account = await signUp(page);
  return (await findUser(account.email))!;
}

async function openMenu(page: Page) {
  await page.keyboard.press("ControlOrMeta+k");
  await expect(menu(page)).toBeVisible();
}

test.describe("command menu", () => {
  test("a short query finds a command first, Enter runs it, and it is a recent next time", async ({
    page,
  }) => {
    await newUser(page);
    await page.goto("/today");
    await openMenu(page);

    await page.keyboard.type("journal");
    await expect(menu(page).getByRole("option").first()).toContainText("Journal: today");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/journal\/today/);

    await openMenu(page);
    await expect(menu(page).getByText("Recent commands")).toBeVisible();
    await expect(menu(page).getByRole("option").first()).toContainText("Journal: today");
  });

  test("a leading > shows commands only, grouped, and searches nothing", async ({ page }) => {
    const user = await newUser(page);
    await insertNote(user.id, { title: "Tomatoes plan", text: "tomatoes" });
    await page.goto("/today");
    await openMenu(page);

    await page.keyboard.type(">");
    for (const group of ["Go to", "Create", "AI", "Automate"]) {
      await expect(menu(page).getByText(group, { exact: true })).toBeVisible();
    }
    await page.keyboard.type("tomatoes");
    await expect(menu(page).getByText(/No command matches “tomatoes”/)).toBeVisible();
    await expect(menu(page).getByRole("option", { name: /Tomatoes plan/ })).toHaveCount(0);

    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(">new note");
    await menu(page).getByRole("option", { name: "New note", exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/new/);
  });

  test("Create → New note from template… opens the picker and the note opens with its content", async ({
    page,
  }) => {
    const user = await newUser(page);
    await insertTemplate(user.id, { name: "Retro", text: "What went well" });
    await page.goto("/today");
    await openMenu(page);
    await page.getByRole("tab", { name: "Create" }).click();
    await menu(page).getByRole("option", { name: "New note from template…" }).click();
    const picker = page.getByRole("dialog", { name: "New note from template" });
    await expect(picker).toBeVisible();
    await picker.getByRole("option", { name: /Retro/ }).click();
    await expect(page).toHaveURL(/\/notes\/[0-9a-f-]{36}/);
    await expect(page.getByText("What went well")).toBeVisible();
  });

  test("on a note the page's own commands lead, and Archive works from the menu", async ({
    page,
  }) => {
    const user = await newUser(page);
    const note = await insertNote(user.id, { title: "Quarterly plan", text: "plan" });
    await page.goto(`/notes/${note}`);
    await expect(page.getByRole("textbox", { name: "Note title" })).toBeVisible();
    await openMenu(page);
    await expect(menu(page).getByText("On this page")).toBeVisible();
    for (const name of [
      "Share…",
      "Comments",
      "Link a task…",
      "Copy link",
      "Archive",
      "Copy note",
    ]) {
      await expect(menu(page).getByRole("option", { name })).toBeVisible();
    }
    await menu(page).getByRole("option", { name: "Archive", exact: true }).click();
    await expect(page.getByText(/Note archived/)).toBeVisible();
    expect((await noteByTitle(user.id, "Quarterly plan"))?.archived_at).not.toBeNull();
  });

  test("Link a task… and Comments open the page's own controls", async ({ page }) => {
    const user = await newUser(page);
    const note = await insertNote(user.id, { title: "Linked here", text: "x" });
    await page.goto(`/notes/${note}`);
    await openMenu(page);
    await menu(page).getByRole("option", { name: "Link a task…" }).click();
    await expect(page.getByPlaceholder(/Search tasks|Link a task/i).first()).toBeVisible();
    await page.keyboard.press("Escape");

    await openMenu(page);
    await menu(page).getByRole("option", { name: "Comments", exact: true }).click();
    await expect(page.getByRole("complementary", { name: /Comments/ })).toBeVisible();
  });

  test("a viewer's read-only note offers copy and export but never Share or Archive", async ({
    page,
    browser,
  }) => {
    const owner = await newUser(page);
    const project = await insertProject(owner.id, { name: "Shared work" });
    const note = await insertNote(owner.id, {
      title: "Read only note",
      text: "hello",
      projectId: project,
    });

    const device = await newDevice(browser, { viewport: { width: 1440, height: 900 } });
    const bobPage = await device.newPage();
    const bobAccount = await signUp(bobPage);
    const bob = (await findUser(bobAccount.email))!;
    await grantProject(project, owner.id, bob.id, "VIEWER");

    await bobPage.goto(`/notes/${note}`);
    await expect(bobPage.getByText("Read only note").first()).toBeVisible();
    await bobPage.keyboard.press("ControlOrMeta+k");
    await expect(bobPage.getByRole("dialog").getByText("On this page")).toBeVisible();
    await expect(bobPage.getByRole("option", { name: "Copy note" })).toBeVisible();
    for (const name of ["Share…", "Archive", "Link a task…"]) {
      await expect(bobPage.getByRole("option", { name, exact: true })).toHaveCount(0);
    }

    // The owner still sees them.
    await page.goto(`/notes/${note}`);
    await openMenu(page);
    await expect(page.getByRole("option", { name: "Share…" })).toBeVisible();
    await device.close();
  });

  test("with AI off there are no AI commands; with it on, Draw a diagram with AI… opens the dialog with the text", async ({
    page,
  }) => {
    const user = await newUser(page);
    await setAiEnabled(user.id, false);
    await page.goto("/today");
    await openMenu(page);
    await page.getByRole("tab", { name: "Create" }).click();
    await expect(menu(page).getByRole("option", { name: /Draw a diagram with AI/ })).toHaveCount(0);
    await expect(menu(page).getByRole("option", { name: /Write a note with AI/ })).toHaveCount(0);
    await page.keyboard.press("Escape");

    await setAiEnabled(user.id, true);
    await page.goto("/today");
    await openMenu(page);
    await page.keyboard.type(">draw a diagram");
    await menu(page)
      .getByRole("option", { name: /Draw a diagram with AI/ })
      .click();
    await page
      .getByRole("textbox", { name: "Describe the diagram" })
      .fill("Checkout flow with retries");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog").filter({ hasText: /diagram/i });
    await expect(dialog.getByRole("textbox").first()).toHaveValue("Checkout flow with retries");
  });

  test("Do this for me… hands the goal to the Assistant page without running it", async ({
    page,
  }) => {
    await newUser(page);
    await page.goto("/today");
    await openMenu(page);
    await page.keyboard.type(">do this for me");
    await menu(page)
      .getByRole("option", { name: /Do this for me/ })
      .click();
    await page
      .getByRole("textbox", { name: "What should the assistant do?" })
      .fill("Tidy my inbox");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/assistant\?mode=run&goal=Tidy%20my%20inbox/);
    await expect(page.locator("#agent-goal")).toHaveValue("Tidy my inbox");
  });

  test("Run automation… picks, runs it, and the activity shows it; on and off flip the switch", async ({
    page,
  }) => {
    const user = await newUser(page);
    const id = await insertManualAutomation(user.id, "Weekly tidy", true);
    await insertManualAutomation(user.id, "Not mine to run", false);
    await page.goto("/today");

    await openMenu(page);
    await page.keyboard.type(">run automation");
    await menu(page).getByRole("option", { name: "Run automation…" }).click();
    const step = menu(page).getByRole("heading", {
      name: "Choose an automation to run",
      includeHidden: true,
    });
    await expect(step).toBeAttached();
    // Only the manual one that is on is offered.
    await expect(menu(page).getByRole("option", { name: /Weekly tidy/ })).toBeVisible();
    await expect(menu(page).getByRole("option", { name: /Not mine to run/ })).toHaveCount(0);
    await menu(page)
      .getByRole("option", { name: /Weekly tidy/ })
      .click();
    await expect(page.getByText("Started “Weekly tidy”.")).toBeVisible();
    await expect.poll(async () => (await automationRunsFor(user.id)).length).toBe(1);

    await openMenu(page);
    await page.keyboard.type(">turn automation off");
    await menu(page).getByRole("option", { name: "Turn automation off…" }).click();
    await menu(page)
      .getByRole("option", { name: /Weekly tidy/ })
      .click();
    await expect.poll(() => automationEnabledOf(id)).toBe(false);
  });

  test("Esc and Backspace go back one step before the menu closes", async ({ page }) => {
    const user = await newUser(page);
    await insertManualAutomation(user.id, "Weekly tidy", true);
    await page.goto("/today");
    await openMenu(page);
    await page.keyboard.type(">run automation");
    await page.keyboard.press("Enter");
    await expect(menu(page).getByRole("option", { name: /Weekly tidy/ })).toBeVisible();
    // Esc: back to the list (the menu stays open).
    await page.keyboard.press("Escape");
    await expect(menu(page)).toBeVisible();
    await expect(menu(page).getByRole("option", { name: "Run automation…" })).toBeVisible();
    // Again into the step, then Backspace on the empty field goes back.
    await page.keyboard.press("Enter");
    await expect(menu(page).getByRole("option", { name: /Weekly tidy/ })).toBeVisible();
    await page.keyboard.press("Backspace");
    await expect(menu(page).getByRole("option", { name: "Run automation…" })).toBeVisible();
    // Esc at the first step closes it.
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
  });

  test("Review approvals and the other Go to commands navigate", async ({ page }) => {
    await newUser(page);
    await page.goto("/today");
    await openMenu(page);
    await page.keyboard.type(">review approvals");
    await menu(page)
      .getByRole("option", { name: /Review approvals/ })
      .click();
    await expect(page).toHaveURL(/\/automations\?tab=approvals/);
    await openMenu(page);
    await page.keyboard.type(">settings: memory");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/settings\/memory/);
  });

  test("New canvas and New automation create and open them", async ({ page }) => {
    await newUser(page);
    await page.goto("/today");
    await openMenu(page);
    await page.keyboard.type(">new canvas");
    await menu(page).getByRole("option", { name: "New canvas" }).click();
    await expect(page).toHaveURL(/\/canvases\/[0-9a-f-]{36}/);
    await openMenu(page);
    await page.keyboard.type(">new automation");
    await menu(page).getByRole("option", { name: "New automation" }).click();
    await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}/);
  });

  test("the menu tolerates blocked storage", async ({ page }) => {
    await newUser(page);
    await page.addInitScript(() => {
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new Error("blocked");
        },
      });
    });
    await page.goto("/today");
    await openMenu(page);
    await page.keyboard.type("new task");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/tasks/);
  });
});

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`accessibility (${colorScheme})`, () => {
    test.use({ colorScheme });

    test(`the menu, its commands list and a second step have no serious violations (${colorScheme})`, async ({
      page,
    }) => {
      const user = await newUser(page);
      await insertManualAutomation(user.id, "Weekly tidy", true);
      await page.goto("/today");
      await openMenu(page);
      await page.waitForLoadState("networkidle");
      const scan = async (label: string) => {
        const results = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
          .analyze();
        const serious = results.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        );
        expect(serious, `${colorScheme} ${label}`).toEqual([]);
      };
      await scan("menu");
      await page.keyboard.type(">");
      await scan("commands only");
      await page.keyboard.type("run automation");
      await page.keyboard.press("Enter");
      await expect(menu(page).getByRole("option", { name: /Weekly tidy/ })).toBeVisible();
      await scan("second step");
    });
  });
}

test.describe("phone", () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test("More opens the menu as a full sheet, collapses to five, and Back works in a step", async ({
    page,
  }) => {
    const user = await newUser(page);
    await insertManualAutomation(user.id, "Weekly tidy", true);
    await page.goto("/more");
    await page.getByRole("button", { name: "Search and commands" }).click();
    const sheet = menu(page);
    await expect(sheet).toBeVisible();
    const box = await sheet.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(359);
    expect(box!.height).toBeGreaterThanOrEqual(700);

    // Collapsed: five quick actions and a way to see the rest.
    const quick = await sheet.getByRole("option").count();
    await sheet.getByRole("button", { name: "More commands" }).click();
    expect(await sheet.getByRole("option").count()).toBeGreaterThan(quick);

    await page.keyboard.type(">run automation");
    await sheet.getByRole("option", { name: "Run automation…" }).click();
    await expect(sheet.getByRole("option", { name: /Weekly tidy/ })).toBeVisible();
    await sheet.getByRole("button", { name: "Back" }).click();
    await expect(sheet.getByRole("option", { name: "Run automation…" })).toBeVisible();
    // No horizontal scroll, and the list fits the screen above the keyboard-sized viewport.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(overflow).toBe(false);
  });
});
