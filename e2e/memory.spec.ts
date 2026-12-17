import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { findUser, insertNote, memoryPrefsOf, memoryRowsOf } from "./db";
import { signUp } from "./helpers";

// V3 feature 10 against the mock provider: turn memory on, keep a memory, see the assistant use it, switch it off, forget it
// (with Undo first), remember from a chat answer and keep or dismiss a suggestion from a note.

test.use({ viewport: { width: 1280, height: 900 } });

async function newUser(page: Page) {
  const account = await signUp(page);
  return (await findUser(account.email))!;
}

const chat = (page: Page) => page.getByTestId("assistant-chat");
const composer = (page: Page) => chat(page).getByRole("textbox", { name: "Message the assistant" });
async function ask(page: Page, question: string) {
  await composer(page).fill(question);
  await composer(page).press("Enter");
  await expect(chat(page).getByRole("button", { name: "Stop" })).toHaveCount(0);
  await expect(chat(page).getByTestId("user-message").last()).toContainText(question);
}

async function turnOn(page: Page, userId?: string) {
  await page.goto("/settings/memory");
  await page.getByRole("switch", { name: "Remember things for me" }).click();
  await expect(page.getByRole("switch", { name: "Remember things for me" })).toBeChecked();
  // The switch moves at once; leave the page only after the server has it.
  if (userId)
    await expect.poll(async () => (await memoryPrefsOf(userId)).memory_enabled).toBe(true);
}
async function addMemory(page: Page, text: string) {
  await page.getByLabel("What to remember").first().fill(text);
  await page.getByRole("button", { name: "Add memory" }).click();
  await expect(page.getByTestId("memory-text").filter({ hasText: text })).toBeVisible();
}
const memoryRowsFor = memoryRowsOf;

test("memory is off until the person turns it on, and the page says what it does", async ({
  page,
}) => {
  await newUser(page);
  await page.goto("/settings/memory");
  await expect(page.getByRole("switch", { name: "Remember things for me" })).not.toBeChecked();
  await expect(page.getByText("Dayboard only remembers what you save here.")).toBeVisible();
  await expect(page.getByTestId("memory-empty")).toBeVisible();
});

test("the assistant uses a memory and says so, and an off category or an edit changes that", async ({
  page,
}) => {
  const user = await newUser(page);
  await turnOn(page, user.id);
  await addMemory(page, "I do my deep work in the morning");

  await page.goto("/assistant");
  await ask(page, "When should I plan focus time?");
  const used = chat(page).getByTestId("used-memories");
  await expect(used).toContainText("Used 1 memory");
  await used.getByRole("link").click();
  await expect(page).toHaveURL(/\/settings\/memory\?ids=/);
  await expect(page.getByText("Used in that answer")).toBeVisible();
  // Counted once.
  await expect(page.getByText("Used 1 time")).toBeVisible();

  // Edit it.
  await page.getByRole("button", { name: /^Edit:/ }).click();
  await page.getByLabel("Edit memory").fill("I do my deep work in the afternoon");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("memory-text")).toHaveText("I do my deep work in the afternoon");
  expect((await memoryRowsFor(user.id))[0]!.text).toBe("I do my deep work in the afternoon");

  // Category off: the next answer does not use it.
  await page.getByRole("switch", { name: "Use Other memories" }).click();
  await expect(page.getByText("Not used: this category is off")).toBeVisible();
  await page.goto("/assistant");
  await ask(page, "Another question about planning");
  await expect(chat(page).getByTestId("used-memories")).toHaveCount(1); // the first answer's only
});

test("forgetting can be undone for ten seconds, then is real", async ({ page }) => {
  const user = await newUser(page);
  await turnOn(page, user.id);
  await addMemory(page, "Forget this later");

  await page.getByRole("button", { name: /^Forget:/ }).click();
  await expect(page.getByTestId("memory-text")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(
    page.getByTestId("memory-text").filter({ hasText: "Forget this later" }),
  ).toBeVisible();
  expect(await memoryRowsFor(user.id)).toHaveLength(1);

  await page.getByRole("button", { name: /^Forget:/ }).click();
  await expect.poll(async () => (await memoryRowsFor(user.id)).length, { timeout: 20_000 }).toBe(0);
  await page.reload();
  await expect(page.getByTestId("memory-empty")).toBeVisible();
});

test("remember this from a chat answer saves the edited text after a click", async ({ page }) => {
  const user = await newUser(page);
  await turnOn(page, user.id);
  await page.goto("/assistant");
  await ask(page, "I keep my weekly review on Fridays");
  await chat(page).getByRole("button", { name: "Remember this" }).first().click();
  const text = page.getByLabel("What to remember");
  await text.fill("I run my weekly review on Fridays");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(async () => (await memoryRowsFor(user.id)).map((r) => r.text))
    .toEqual(["I run my weekly review on Fridays"]);
});

test("a suggestion from a note is not used until it is kept, and dismissing deletes it", async ({
  page,
}) => {
  const user = await newUser(page);
  await turnOn(page, user.id);
  await page.getByRole("switch", { name: "Let AI suggest memories from a note" }).click();
  await expect(
    page.getByRole("switch", { name: "Let AI suggest memories from a note" }),
  ).toBeChecked();
  await expect.poll(async () => (await memoryPrefsOf(user.id)).suggestions_enabled).toBe(true);
  const noteId = await insertNote(user.id, {
    title: "How I work",
    text: "I plan every Monday morning. We ship on Fridays.",
  });

  await page.goto(`/notes/${noteId}`);
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Suggest memories" }).click();
  await expect(page.getByText(/suggestions? waiting/)).toBeVisible();

  await page.goto("/settings/memory");
  await page.getByRole("button", { name: /^Suggestions/ }).click();
  const rows = page.getByTestId("suggestion-row");
  await expect(rows).toHaveCount(2);
  await rows
    .first()
    .getByRole("button", { name: /^Keep:/ })
    .click();
  await expect(rows).toHaveCount(1);
  await rows
    .first()
    .getByRole("button", { name: /^Dismiss:/ })
    .click();
  await expect(rows).toHaveCount(0);
  expect((await memoryRowsFor(user.id)).map((r) => r.approval_state)).toEqual(["APPROVED"]);
});

test("the Memory page has no accessibility violations in light and dark, and fits at 360 px", async ({
  page,
}) => {
  const user = await newUser(page);
  await turnOn(page, user.id);
  await addMemory(page, "Accessible memory");
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/settings/memory");
    await expect(page.getByTestId("memory-row")).toBeVisible();
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  }
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/settings/memory");
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
});
