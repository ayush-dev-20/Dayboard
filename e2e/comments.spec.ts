import { expect } from "@playwright/test";
import { test } from "./fixtures";
import {
  emailOnMentionFor,
  findUser,
  grantProject,
  insertNote,
  insertProject,
  insertTask,
} from "./db";
import { newDevice, signUp } from "./helpers";

// V3 feature 06 slice A: a collaborator opens a shared task from the project and the people talk in a thread.

test.describe("comments on a shared task", () => {
  test("a commenter opens the task, comments, the owner replies and resolves, a viewer only reads", async ({
    browser,
    page,
  }) => {
    test.slow();
    const owner = await signUp(page, { name: "Olivia Owner" });
    const ownerRow = (await findUser(owner.email))!;
    const projectId = await insertProject(ownerRow.id, { name: "Launch" });
    await insertTask(ownerRow.id, { title: "Write the plan", projectId });

    const guestContext = await newDevice(browser);
    const guestPage = await guestContext.newPage();
    const guest = await signUp(guestPage, { name: "Gus Guest" });
    const guestRow = (await findUser(guest.email))!;
    await grantProject(projectId, ownerRow.id, guestRow.id, "COMMENTER");

    const viewerContext = await newDevice(browser);
    const viewerPage = await viewerContext.newPage();
    const viewer = await signUp(viewerPage, { name: "Vera Viewer" });
    const viewerRow = (await findUser(viewer.email))!;
    await grantProject(projectId, ownerRow.id, viewerRow.id, "VIEWER");

    // The commenter opens the task from the shared project (a link, so it works inside the read-only page).
    await guestPage.goto(`/projects/${projectId}`);
    await guestPage.getByRole("button", { name: "Write the plan", exact: true }).click();
    const panel = guestPage.getByRole("complementary", { name: "Task detail" });
    await expect(panel).toBeVisible();
    await expect(panel.getByLabel("Task title")).toBeDisabled();
    await expect(panel.getByText("No comments yet.")).toBeVisible();

    await panel.getByLabel("New comment").fill("Can we ship this on Friday?");
    await panel.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(panel.getByText("Can we ship this on Friday?")).toBeVisible();
    await expect(panel.getByText("Gus Guest")).toBeVisible();

    // The owner sees it, replies and resolves.
    await page.goto(`/projects/${projectId}`);
    await page.getByRole("button", { name: "Write the plan", exact: true }).click();
    const ownerPanel = page.getByRole("complementary", { name: "Task detail" });
    await expect(ownerPanel.getByText("Can we ship this on Friday?")).toBeVisible();
    await ownerPanel.getByRole("button", { name: "Reply", exact: true }).first().click();
    await ownerPanel.getByLabel("Reply").fill("Yes, Friday works.");
    await ownerPanel.getByRole("button", { name: "Reply", exact: true }).last().click();
    await expect(ownerPanel.getByText("Yes, Friday works.")).toBeVisible();
    await ownerPanel.getByRole("button", { name: "Resolve" }).click();
    // A resolved thread folds away under "Show resolved".
    await expect(ownerPanel.getByText("Show resolved (1)")).toBeVisible();
    await ownerPanel.getByText("Show resolved (1)").click();
    await expect(ownerPanel.getByText(/Resolved by Olivia Owner/)).toBeVisible();

    // A viewer reads it and has no box.
    await viewerPage.goto(`/projects/${projectId}`);
    await viewerPage.getByRole("button", { name: "Write the plan", exact: true }).click();
    const viewerPanel = viewerPage.getByRole("complementary", { name: "Task detail" });
    await expect(viewerPanel.getByText("Show resolved (1)")).toBeVisible();
    await expect(viewerPanel.getByText("You can view comments, not add them.")).toBeVisible();
    await expect(viewerPanel.getByLabel("New comment")).toHaveCount(0);

    await guestContext.close();
    await viewerContext.close();
  });
});

test.describe("comments on a paragraph of a shared note", () => {
  test("start a thread on a paragraph, see the marker, answer as a commenter, and detach when the text goes", async ({
    browser,
    page,
  }) => {
    test.slow();
    const owner = await signUp(page, { name: "Olivia Owner" });
    const ownerRow = (await findUser(owner.email))!;
    const projectId = await insertProject(ownerRow.id, { name: "Docs" });
    const noteId = await insertNote(ownerRow.id, {
      title: "Spec",
      text: "First paragraph",
      projectId,
    });

    const guestContext = await newDevice(browser);
    const guestPage = await guestContext.newPage();
    const guest = await signUp(guestPage, { name: "Gus Guest" });
    const guestRow = (await findUser(guest.email))!;
    await grantProject(projectId, ownerRow.id, guestRow.id, "COMMENTER");

    // The owner opens the note (this numbers its blocks), comments on the paragraph with the keyboard.
    await page.goto(`/notes/${noteId}`);
    const text = page.locator(".rich-text-document .ProseMirror");
    await expect(text).toContainText("First paragraph");
    await text.getByText("First paragraph").click();
    await page.keyboard.press("ControlOrMeta+Alt+m");
    const panel = page.getByRole("complementary", { name: "Comments" });
    await expect(panel).toBeVisible();
    await expect(panel.getByText("First paragraph")).toBeVisible();
    await panel.getByLabel("Comment on the selected text").fill("Can we expand this?");
    await panel.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(panel.getByText("Can we expand this?")).toBeVisible();
    await expect(page.getByRole("button", { name: "1 comment" })).toBeVisible();

    // The commenter sees the marker on the read-only text and replies.
    await guestPage.goto(`/notes/${noteId}`);
    await expect(guestPage.locator(".rich-text-document .ProseMirror")).toHaveAttribute(
      "contenteditable",
      "false",
    );
    await guestPage.getByRole("button", { name: "1 comment" }).click();
    const guestPanel = guestPage.getByRole("complementary", { name: "Comments" });
    await expect(guestPanel.getByText("Can we expand this?")).toBeVisible();
    await guestPanel.getByRole("button", { name: "Reply", exact: true }).first().click();
    await guestPanel.getByLabel("Reply").fill("I can add an example.");
    await guestPanel.getByRole("button", { name: "Reply", exact: true }).last().click();
    await expect(guestPanel.getByText("I can add an example.")).toBeVisible();

    // The owner removes the paragraph: the thread stays, detached, with its quote.
    await page.reload();
    const paragraph = page.locator(".rich-text-document .ProseMirror p", {
      hasText: "First paragraph",
    });
    await paragraph.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.getByRole("button", { name: /^Comments, 1 open/ }).click();
    const ownerPanel = page.getByRole("complementary", { name: "Comments" });
    await expect(ownerPanel.getByText("The text this was about was removed.")).toBeVisible();
    await expect(ownerPanel.getByText("First paragraph")).toBeVisible();

    await guestContext.close();
  });
});

test.describe("mentions and the bell", () => {
  test("a mention shows in the other person's bell and opens the thread; the list is access-checked", async ({
    browser,
    page,
  }) => {
    test.slow();
    const owner = await signUp(page, { name: "Olivia Owner" });
    const ownerRow = (await findUser(owner.email))!;
    const projectId = await insertProject(ownerRow.id, { name: "Ops" });
    const taskId = await insertTask(ownerRow.id, { title: "Rotate the keys", projectId });

    const guestContext = await newDevice(browser);
    const guestPage = await guestContext.newPage();
    const guest = await signUp(guestPage, { name: "Gus Guest" });
    const guestRow = (await findUser(guest.email))!;
    await grantProject(projectId, ownerRow.id, guestRow.id, "EDITOR");

    // Gus mentions Olivia from the task, picking her from the suggestions (only people with access are offered).
    await guestPage.goto(`/tasks/${taskId}`);
    const box = guestPage.getByLabel("New comment");
    await box.click();
    await box.pressSequentially("Please check @Oli");
    const option = guestPage.getByRole("option", { name: "Olivia Owner" });
    await expect(option).toBeVisible();
    await expect(guestPage.getByRole("option")).toHaveCount(1);
    await option.click();
    await box.pressSequentially("before Friday");
    await guestPage.getByRole("button", { name: "Comment", exact: true }).click();
    // Sent: the box empties and the thread shows the comment (as text with the name, not the raw token).
    await expect(box).toHaveValue("");
    await expect(
      guestPage.locator("p", { hasText: "Please check @Olivia Owner before Friday" }),
    ).toBeVisible();

    // Olivia's bell shows it; choosing it opens the task on that thread and marks it read.
    await page.goto("/today");
    const bell = page.getByRole("button", { name: /^Notifications, 1 unread/ });
    await expect(bell).toBeVisible();
    await bell.click();
    await page
      .getByRole("button", { name: /Gus Guest mentioned you in “Rotate the keys”/ })
      .click();
    await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}\\?comment=`));
    await expect(page.getByText("Please check @Olivia Owner before Friday")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Notifications, 0 unread/ })).toBeVisible();

    // Create task from the thread (an editor and the owner may).
    await page.getByRole("button", { name: "Create task" }).click();
    await expect(page.getByText("Task created ·")).toBeVisible();

    await guestContext.close();
  });

  test("the mention email switch is in Settings, off by default", async ({ page }) => {
    const account = await signUp(page);
    const user = (await findUser(account.email))!;
    await page.goto("/settings/account");
    const toggle = page.getByRole("switch", { name: "Email me when I'm mentioned" });
    await expect(toggle).toBeVisible();
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(toggle).toBeChecked();
    // Saved on the server before the page is left.
    await expect.poll(() => emailOnMentionFor(user.id)).toBe(true);
    await page.reload();
    await expect(page.getByRole("switch", { name: "Email me when I'm mentioned" })).toBeChecked();
  });
});
