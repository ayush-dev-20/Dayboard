import { expect } from "@playwright/test";
import { test } from "./fixtures";
import { eventsFor, findUser, taskByTitle } from "./db";
import { addTask, signUp, taskRow } from "./helpers";

// V3 feature 07 §10: a task completed in the browser leaves one `task.completed` event in the log, written by the person
// who clicked it, and finishing it again after Undo leaves one more, never a duplicate for the same click.

test("completing a task in the UI writes one event per completion", async ({ page }) => {
  test.slow();
  const account = await signUp(page);
  const user = (await findUser(account.email))!;
  await page.goto("/tasks");
  await addTask(page, "Ship the release");

  // Creating it wrote one task.created, by this person, from a click.
  await expect.poll(async () => (await eventsFor(user.id, "task.created")).length).toBe(1);
  const [created] = await eventsFor(user.id, "task.created");
  expect(created).toMatchObject({ source: "USER", actor_id: user.id });

  const row = taskRow(page, "Ship the release");
  const checkbox = row.getByRole("checkbox");
  await checkbox.click();
  await expect(checkbox).toBeChecked();
  await expect.poll(async () => (await eventsFor(user.id, "task.completed")).length).toBe(1);

  const [task] = await taskByTitle(user.id, "Ship the release");
  const [completed] = await eventsFor(user.id, "task.completed");
  expect(completed).toMatchObject({ entity_id: task!.id, source: "USER", actor_id: user.id });

  // Undo reopens it (one reopened event); completing again is the second completion, not a repeat of the first.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(checkbox).not.toBeChecked();
  await expect.poll(async () => (await eventsFor(user.id, "task.reopened")).length).toBe(1);
  await checkbox.click();
  await expect(checkbox).toBeChecked();
  await expect.poll(async () => (await eventsFor(user.id, "task.completed")).length).toBe(2);

  // No event carries what the task was called.
  const all = await eventsFor(user.id);
  expect(JSON.stringify(all)).not.toContain("Ship the release");
  expect(new Set(all.map((e) => e.correlation_id)).size).toBeGreaterThan(1);
});
