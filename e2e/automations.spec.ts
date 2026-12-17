import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import {
  automationRunsFor,
  findUser,
  insertProject,
  insertTask,
  insertTemplate,
  makeAutomationSchedulesDue,
  notesOf,
  softDeleteProject,
} from "./db";
import { signUp, taskRow } from "./helpers";

// V3 feature 08 §8 (E2E): build an automation in the browser, read its sentence, test it, turn it on, and watch it work
// through the real worker path (events, then runs, driven by tick mode).

test.use({ viewport: { width: 1440, height: 900 } });

const TICK = { authorization: "Bearer e2e-tick-secret-0123456789abcdefghijkl" };

/** Moves events to the matcher and runs the jobs they cause (two rounds: an event, then the run it queued). */
async function work(page: Page) {
  for (let i = 0; i < 2; i++) {
    await makeAutomationSchedulesDue();
    const response = await page.request.post("/api/jobs/tick", { headers: TICK });
    expect(response.ok()).toBe(true);
  }
}

async function newUser(page: Page) {
  const account = await signUp(page);
  return (await findUser(account.email))!;
}

async function newAutomation(page: Page) {
  await page.goto("/automations");
  await page.getByRole("button", { name: "New automation" }).first().click();
  await expect(page.getByLabel("Name")).toBeVisible();
}

/** The builder, filled in: when a task in `project` is completed, create a note from `template`. */
async function buildReview(
  page: Page,
  project: string,
  template: string,
  options: { ask?: boolean } = {},
) {
  await newAutomation(page);
  await page.getByLabel("Name").fill("Review notes");
  await page.getByRole("button", { name: "Add condition" }).click();
  await page.getByLabel("Check").selectOption({ label: "Project" });
  await page.getByLabel("Which project").selectOption({ label: project });
  await page.getByLabel("Do", { exact: true }).selectOption({ label: "Create a note" });
  await page.getByLabel("From template").selectOption({ label: template });
  await page.getByLabel("In project").selectOption({ label: "Same project as the item" });
  await page.getByLabel("Title (optional)").fill("Review: {{task.title}}");
  if (options.ask) await page.getByLabel("Ask me first").check();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
}

test("build, test and turn on an automation, then a completed task makes one note", async ({
  page,
}) => {
  test.slow();
  const user = await newUser(page);
  const project = await insertProject(user.id, { name: "OZZI" });
  await insertTemplate(user.id, {
    name: "Review",
    titlePattern: "Review",
    text: "What went well?",
  });
  const taskId = await insertTask(user.id, { title: "Fix the bug", projectId: project });
  void taskId;

  await buildReview(page, "OZZI", "Review");

  // The sentence reads in plain words, and it is a live region.
  const sentence = page.getByTestId("preview-sentence");
  await expect(sentence).toContainText("When a task is completed, if its project is “OZZI”");
  await expect(sentence).toContainText("create a note from the “Review” template");
  await expect(sentence).toHaveAttribute("aria-live", "polite");

  // Test: pick the task, see what would happen. Nothing is created.
  await page.getByLabel("Try it on a task").selectOption({ label: "Fix the bug" });
  await page.getByRole("button", { name: "Test", exact: true }).click();
  const report = page.getByTestId("test-report");
  await expect(report).toContainText("It would run");
  await expect(report).toContainText("Would create a note titled “Review: Fix the bug”");
  expect(await notesOf(user.id)).toHaveLength(0);

  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByTestId("automation-state")).toHaveText("On");

  // Complete the task.
  await page.goto("/tasks");
  await taskRow(page, "Fix the bug").getByRole("checkbox").click();
  await expect(taskRow(page, "Fix the bug").getByRole("checkbox")).toBeChecked();
  await work(page);
  await expect.poll(async () => (await notesOf(user.id)).length).toBe(1);
  const [note] = await notesOf(user.id);
  expect(note!.title).toBe("Review: Fix the bug");
  // More work makes no second note.
  await work(page);
  expect(await notesOf(user.id)).toHaveLength(1);

  // Activity shows the run, its result and its steps.
  await page.goto("/automations?tab=activity");
  const row = page.getByTestId("run-row").first();
  await expect(row).toContainText("Review notes");
  await expect(row).toContainText("Succeeded");
  await row.getByRole("button", { name: "Review notes" }).click();
  await expect(row.getByRole("list", { name: "Steps" })).toContainText("create a note");
});

test("a task in another project is skipped, with the reason", async ({ page }) => {
  test.slow();
  const user = await newUser(page);
  const project = await insertProject(user.id, { name: "OZZI" });
  await insertProject(user.id, { name: "Elsewhere" });
  await insertTemplate(user.id, { name: "Review", text: "x" });
  await insertTask(user.id, { title: "Not mine", projectId: null });
  void project;
  await buildReview(page, "OZZI", "Review");
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByTestId("automation-state")).toHaveText("On");

  await page.goto("/tasks");
  await taskRow(page, "Not mine").getByRole("checkbox").click();
  await expect(taskRow(page, "Not mine").getByRole("checkbox")).toBeChecked();
  await work(page);
  await expect
    .poll(async () => (await automationRunsFor(user.id)).map((r) => r.status))
    .toEqual(["SKIPPED"]);
  expect(await notesOf(user.id)).toHaveLength(0);
  await page.goto("/automations?tab=activity");
  await expect(page.getByTestId("run-row").first()).toContainText("The conditions were not met");
});

test("an Ask me first action waits in Approvals, and approving it makes the note once", async ({
  page,
}) => {
  test.slow();
  const user = await newUser(page);
  const project = await insertProject(user.id, { name: "OZZI" });
  await insertTemplate(user.id, { name: "Review", text: "x" });
  await insertTask(user.id, { title: "Ask first", projectId: project });
  await buildReview(page, "OZZI", "Review", { ask: true });
  await expect(page.getByTestId("preview-sentence")).toContainText("(after you approve)");
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByTestId("automation-state")).toHaveText("On");

  await page.goto("/tasks");
  await taskRow(page, "Ask first").getByRole("checkbox").click();
  await expect(taskRow(page, "Ask first").getByRole("checkbox")).toBeChecked();
  await work(page);
  await expect
    .poll(async () => (await automationRunsFor(user.id)).map((r) => r.status))
    .toEqual(["WAITING_APPROVAL"]);
  expect(await notesOf(user.id)).toHaveLength(0);

  await page.goto("/automations?tab=approvals");
  const card = page.getByTestId("approval-card");
  await expect(card).toContainText("“Review notes” wants to create a note");
  await card.getByRole("button", { name: "Review" }).click();
  await expect(card.getByRole("list", { name: "What would change" })).toContainText(
    "Review: Ask first",
  );
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Nothing is waiting for you.")).toBeVisible();
  await work(page);
  await expect.poll(async () => (await notesOf(user.id)).length).toBe(1);
  await work(page);
  expect(await notesOf(user.id)).toHaveLength(1);
});

test("deleting the project makes the next run fail with a message that says what to do, and Retry works after the fix", async ({
  page,
}) => {
  test.slow();
  const user = await newUser(page);
  const gone = await insertProject(user.id, { name: "Doomed" });
  await insertProject(user.id, { name: "Fresh" });
  await insertTask(user.id, { title: "Move me", projectId: null });

  await newAutomation(page);
  await page.getByLabel("Name").fill("Move to Doomed");
  await page.getByLabel("Do", { exact: true }).selectOption({ label: "Move to a project" });
  await page.getByLabel("Project", { exact: true }).selectOption({ label: "Doomed" });
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByTestId("automation-state")).toHaveText("On");
  const builderUrl = page.url();

  await softDeleteProject(gone);
  await page.goto("/tasks");
  await taskRow(page, "Move me").getByRole("checkbox").click();
  await expect(taskRow(page, "Move me").getByRole("checkbox")).toBeChecked();
  await work(page);
  await expect
    .poll(async () => (await automationRunsFor(user.id)).map((r) => r.error_code))
    .toEqual(["PROJECT_GONE"]);

  await page.goto("/automations?tab=activity");
  const row = page.getByTestId("run-row").first();
  await expect(row).toContainText(
    "The project no longer exists. Edit the automation to choose another.",
  );

  // Fix it: choose the other project. Editing turns it off, so read the sentence and turn it on again, then Retry.
  await page.goto(builderUrl);
  await page.getByLabel("Project", { exact: true }).selectOption({ label: "Fresh" });
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("automation-state")).toHaveText("Off");
  await expect(page.getByRole("button", { name: "Turn on" })).toBeEnabled();
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByTestId("automation-state")).toHaveText("On");
  await page.goto("/automations?tab=activity");
  await page.getByRole("button", { name: "Retry" }).click();
  await work(page);
  await expect
    .poll(async () => (await automationRunsFor(user.id)).map((r) => r.status))
    .toEqual(["SUCCEEDED"]);
});

test("a switched-off automation runs nothing", async ({ page }) => {
  test.slow();
  const user = await newUser(page);
  await insertTask(user.id, { title: "Quiet task" });
  await newAutomation(page);
  await page.getByRole("button", { name: "Save changes" }).isDisabled();
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByTestId("automation-state")).toHaveText("On");
  await page.getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByTestId("automation-state")).toHaveText("Off");

  await page.goto("/tasks");
  await taskRow(page, "Quiet task").getByRole("checkbox").click();
  await expect(taskRow(page, "Quiet task").getByRole("checkbox")).toBeChecked();
  await work(page);
  expect(await automationRunsFor(user.id)).toHaveLength(0);
});

test("the list says what each automation does, with On and Off in words", async ({ page }) => {
  const user = await newUser(page);
  void user;
  await page.goto("/automations");
  await expect(page.getByText("Automations do the small repeating things for you.")).toBeVisible();
  await page.getByRole("button", { name: "Add the example (turned off)" }).click();
  await expect(page.getByLabel("Name")).toHaveValue("Review note when I complete a task");
  await page.goto("/automations");
  const list = page.getByRole("list", { name: "Automations" });
  await expect(list).toContainText(
    "When a task is completed, create a note in the same project titled “Review: {{task.title}}”, linked to the task.",
  );
  await expect(list).toContainText("Off");
  await expect(list).toContainText("Not run yet");
});

test.describe("accessibility", () => {
  async function scan(page: Page, label: string) {
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    const serious = results.violations.filter(
      (v) => v.impact === "serious" || v.impact === "critical",
    );
    expect(
      serious.map(
        (v) =>
          `${v.id}: ${v.help} ${v.nodes
            .slice(0, 3)
            .map((n) => n.target.join(" "))
            .join(" | ")}`,
      ),
      label,
    ).toEqual([]);
  }

  for (const theme of ["light", "dark"] as const) {
    test(`axe passes on the list, builder, Activity and approval card (${theme})`, async ({
      page,
    }) => {
      test.slow();
      await page.emulateMedia({ colorScheme: theme });
      const user = await newUser(page);
      const project = await insertProject(user.id, { name: "OZZI" });
      await insertTemplate(user.id, { name: "Review", text: "x" });
      await insertTask(user.id, { title: "Scan me", projectId: project });
      await buildReview(page, "OZZI", "Review", { ask: true });
      await scan(page, "builder");
      await page.getByRole("button", { name: "Test", exact: true }).click();
      await scan(page, "builder with a test result");
      await page.getByRole("button", { name: "Turn on" }).click();
      await expect(page.getByTestId("automation-state")).toHaveText("On");
      await page.goto("/automations");
      await expect(page.getByRole("list", { name: "Automations" })).toBeVisible();
      await scan(page, "list");
      await page.goto("/tasks");
      await taskRow(page, "Scan me").getByRole("checkbox").click();
      await expect(taskRow(page, "Scan me").getByRole("checkbox")).toBeChecked();
      await work(page);
      await page.goto("/automations?tab=activity");
      await expect(page.getByTestId("run-row").first()).toBeVisible();
      await scan(page, "activity");
      await page.goto("/automations?tab=approvals");
      await expect(page.getByTestId("approval-card")).toBeVisible();
      await scan(page, "approvals");
    });
  }
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 360, height: 740 } });
  test("the builder is a single column that does not scroll sideways", async ({ page }) => {
    test.slow();
    const user = await newUser(page);
    await insertProject(user.id, { name: "OZZI" });
    await insertTemplate(user.id, { name: "Review", text: "x" });
    await newAutomation(page);
    await page.getByRole("button", { name: "Add condition" }).click();
    await page.getByRole("button", { name: "Add action" }).click();
    await page.getByRole("button", { name: "Move action 2 up" }).click();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(page.getByTestId("preview-sentence")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
  });
});
