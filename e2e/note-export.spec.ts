import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { findUser, insertNoteDoc } from "./db";
import { signUp } from "./helpers";

// Notes export: "Download as Markdown" gives a .md file with the note's structure, and "Export as PDF" opens a page made for
// paper that prints through the browser, with real text, in light colours, without the app around it.

const t = (text: string, marks: { type: string }[] = []) => ({ type: "text", text, marks });
const p = (...content: ReturnType<typeof t>[]) => ({ type: "paragraph", content });

const DOC = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2 }, content: [t("Goals")] },
    p(t("Ship "), t("the release", [{ type: "bold" }]), t(" this week.")),
    {
      type: "bulletList",
      content: [
        { type: "listItem", content: [p(t("write the notes"))] },
        { type: "listItem", content: [p(t("tell the team"))] },
      ],
    },
    {
      type: "taskList",
      content: [{ type: "taskItem", attrs: { checked: true }, content: [p(t("tag the build"))] }],
    },
    { type: "codeBlock", attrs: { language: "ts" }, content: [t("const answer = 42;")] },
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            { type: "tableHeader", content: [p(t("Owner"))] },
            { type: "tableHeader", content: [p(t("Status"))] },
          ],
        },
        {
          type: "tableRow",
          content: [
            { type: "tableCell", content: [p(t("Ada"))] },
            { type: "tableCell", content: [p(t("Done"))] },
          ],
        },
      ],
    },
  ],
};

async function newUser(page: Page) {
  const account = await signUp(page);
  return (await findUser(account.email))!;
}

const moreActions = (page: Page) => page.getByRole("button", { name: "More actions", exact: true });

test("download as Markdown gives a file named after the note, with its structure", async ({
  page,
}) => {
  const user = await newUser(page);
  const id = await insertNoteDoc(user.id, "Release: plan / v2", DOC, "Goals");
  await page.goto(`/notes/${id}`);
  await expect(page.getByRole("textbox", { name: "Note content" })).toContainText("Goals");

  await moreActions(page).click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Download as Markdown" }).click();
  const file = await download;

  // Characters a file system refuses are gone from the name.
  expect(file.suggestedFilename()).toBe("Release plan v2.md");
  const content = await readFile((await file.path())!, "utf8");
  expect(content.startsWith("# Release: plan / v2\n\n")).toBe(true);
  expect(content).toContain("## Goals");
  expect(content).toContain("Ship **the release** this week.");
  expect(content).toMatch(/^[-*] write the notes$/m);
  expect(content).toMatch(/- \[x\] tag the build/);
  expect(content).toContain("```ts\nconst answer = 42;\n```");
  expect(content).toContain("| Owner | Status |");
  expect(content).toContain("| Ada | Done |");
  expect(content.endsWith("\n")).toBe(true);
});

test("export as PDF opens a print page with the note's structure and starts the print", async ({
  page,
}) => {
  test.slow();
  const user = await newUser(page);
  // The print dialog is the browser's own, so the test only counts the call.
  await page.context().addInitScript(() => {
    (window as unknown as { __prints: number }).__prints = 0;
    window.print = () => {
      (window as unknown as { __prints: number }).__prints += 1;
    };
  });
  const id = await insertNoteDoc(user.id, "Release plan", DOC, "Goals");
  await page.goto(`/notes/${id}`);
  await expect(page.getByRole("textbox", { name: "Note content" })).toContainText("Goals");

  await moreActions(page).click();
  const popup = page.context().waitForEvent("page");
  await page.getByRole("menuitem", { name: "Export as PDF" }).click();
  const sheet = await popup;
  await sheet.waitForLoadState();

  await expect(sheet).toHaveURL(new RegExp(`/print/notes/${id}$`));
  await expect(sheet).toHaveTitle("Release plan · Dayboard");
  // No app around it: no sidebar, no top bar.
  await expect(sheet.getByRole("navigation")).toHaveCount(0);
  await expect(sheet.getByRole("heading", { level: 1, name: "Release plan" })).toBeVisible();

  const body = sheet.locator(".print-sheet .ProseMirror");
  await expect(body.getByRole("heading", { level: 2, name: "Goals" })).toBeVisible();
  await expect(body.locator("strong", { hasText: "the release" })).toBeVisible();
  await expect(body.locator('ul:not([data-type="taskList"]) > li')).toHaveCount(2);
  await expect(body.locator("pre code")).toContainText("const answer = 42;");
  await expect(body.locator("table th")).toHaveText(["Owner", "Status"]);
  await expect(body.locator("table td")).toHaveText(["Ada", "Done"]);
  // Read only: nothing to type into.
  await expect(body).toHaveAttribute("contenteditable", "false");

  // It asked the browser to print once the page was ready, and the bar can ask again.
  await expect
    .poll(() => sheet.evaluate(() => (window as never as { __prints: number }).__prints))
    .toBe(1);
  await sheet.getByRole("button", { name: "Print or save as PDF" }).click();
  expect(await sheet.evaluate(() => (window as never as { __prints: number }).__prints)).toBe(2);

  // On paper the bar is gone and the page is light; the browser writes a real PDF from it.
  await sheet.emulateMedia({ media: "print" });
  await expect(sheet.locator(".print-toolbar")).toBeHidden();
  const pdf = await sheet.pdf({
    format: "A4",
    printBackground: true,
  });
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  expect(pdf.length).toBeGreaterThan(5_000);
});

test("the print page is only for people who can read the note", async ({ page, browser }) => {
  const owner = await newUser(page);
  const id = await insertNoteDoc(owner.id, "Private plan", DOC, "Goals");
  expect((await page.goto(`/print/notes/${id}`))?.status()).toBe(200);

  // Someone else gets what a missing note gets.
  const other = await browser.newContext();
  const stranger = await other.newPage();
  await signUp(stranger);
  const response = await stranger.goto(`/print/notes/${id}`);
  expect(response?.status()).toBe(404);
  await expect(stranger.getByText("We couldn't find that")).toBeVisible();
  expect((await stranger.goto(`/print/notes/not-an-id`))?.status()).toBe(404);
  await other.close();

  // Signed out, it asks for sign-in and comes back.
  const anon = await browser.newContext();
  const visitor = await anon.newPage();
  await visitor.goto(`/print/notes/${id}`);
  await expect(visitor).toHaveURL(/\/sign-in\?next=%2Fprint%2Fnotes%2F/);
  await anon.close();
});
