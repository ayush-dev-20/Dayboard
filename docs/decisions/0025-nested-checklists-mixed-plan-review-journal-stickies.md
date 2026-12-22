# 0025. Nested checklists, a day plan that mixes tasks, todos and sticky notes, and a review that counts the journal and sticky notes

**Status:** Accepted
**Date:** 2026-12-22
**Phase:** V3

## Context

Three reports from using the app, each one a place where an earlier spec drew a line the person now wants moved:

1. **Plan my day** (V1 feature 08) offered only ordinary tasks. Todos (V1) and sticky notes (V3 feature 01 §13, tasks that live on a drawing and are left out of every task query) could never be planned.
2. **Checklists were not nested** (V2 feature 01 §Checklists, "unchanged"; nested checklists listed as out of scope). Tab on a checkbox did nothing.
3. **The weekly review** (V2 feature 15) counted tasks, todos, notes, projects, calendar, postponements and inbox. The journal (V3 feature 02) and sticky notes did not exist when it was written.

## Decision

- **Plan my day** takes candidates from three loaders (`loadPlanCandidates` for tasks, `loadPlanTodos`, `loadPlanStickies`), tasks first, so a long list never cuts tasks for the sake of todos. Each proposal carries a `kind` taken from our own data, never from the model. The stream keeps the field name `taskId` (an id of any kind; ids never collide). Applying moves the date through the action that already owns that kind (`updateTodo`, or `updateTask` for a task and a sticky note). **Focus stays a task only** (`setFocusTask` still requires an ordinary task), so the Focus choice is shown on task rows only. The prompt is `PLAN_DAY_V3`.
- **Checklists nest** with Tiptap's own `TaskItem` `nested: true`: Tab and Shift+Tab, and the toolbar Indent and Outdent. A checklist counts toward the six-level list limit, in the editor and on the server, like bullets and numbers. A done parent strikes through only its own text. No migration: the stored JSON already allowed a list inside an item on the server; older notes simply have none.
- **The weekly review** gets two facts, `journal` (the days of the week with writing in an entry: ids and dates only, the "has writing" test runs inside the database, no text is read) and `stickies` (made, completed and still open, on drawings the person can see, apart from the ordinary task counts). `FACTS_VERSION` is 2. Both fields are optional in the type so a review stored at version 1 renders without them and cannot be pointed at. The model may base a suggestion on them (`journal`, `stickies`); the prompt is `WEEKLY_REVIEW_V2` and tells it to describe, never to judge or guess at an entry's contents. Carry-forward stays tasks-only.

## Alternatives considered

- **A fourth, separate "plan" stream for todos and sticky notes:** two dialogs for one day.
- **Letting a todo or a sticky note be the Focus:** `focusTaskId` is a task id and the Today hero, progress ring and reminders read it as one; widening it is a separate feature.
- **Counting sticky notes inside the ordinary completed-task numbers:** the numbers would change for every existing review, and the product rule is that tasks leave stickies out.
- **Putting a short excerpt of each journal entry in the review:** useful, but it moves private text into the stored facts and the model's prompt. Days only, for now.
- **A stricter checklist depth limit than lists:** one rule is easier to explain.

## Consequences

- Todos are an open-ended set (undated ones too, as Today shows them), so Plan my day now sometimes offers a todo with no date; planning it gives it today's date.
- Reviews made before this change show no Journal or Sticky notes block, and Regenerate does not back-fill them; a new "week so far" does.
- The plain-text copy of a note (search) lists nested checklist items on their own lines without indentation, like bullets today.
- Markdown copy and the HTML copy already handled a list inside an item, so nested checklists copy out with their nesting.
