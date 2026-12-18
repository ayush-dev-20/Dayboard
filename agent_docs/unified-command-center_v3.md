# Feature: Unified command center

**Phase:** V3 (feature 11)
**Status:** Done
**Date:** 2026-12-17

## What was built

- **One typed registry** (`src/lib/commands/`): pure data for Navigate (every sidebar page and Settings tab), Create (task, todo, note, note from template, journal entry, canvas, diagram with AI, project, template, automation, capture, voice), AI (Ask, Do this for me…, Open the assistant, Summarize this note) and Automate (Run, Turn on, Turn off, activity, Review approvals with a count). `command-menu.tsx` no longer holds a list; it renders the registry.
- **Context commands from the page.** A page or control calls `usePageCommands({...})` with only what the person can do there; the menu lists those first under "On this page". Built for notes and journal entries (Share…, Copy link, Comments, Link a task…, Archive, Summarize, Copy note, Copy as Markdown, Download as Markdown, Export as PDF), projects (Share project…), tasks (Comments, Link a note…, Link a canvas…) and canvases (Draw with AI…, Link a task…, Export as PNG/SVG, Copy link).
- **Menu behaviour:** `>` shows commands only; a short query that closely matches a title lists commands before search hits (Enter runs it); the last five commands are "Recent commands" (this device only, `localStorage`); second steps for automations (pick) and for free text ("Do this for me…" → `/assistant?mode=run&goal=…`, "Draw a diagram with AI…" → the existing dialog); Esc, Back and Backspace-on-empty go back one step.
- **Phone:** the same component as a full sheet; the empty state shows five quick actions and a "More commands" button; More has a "Search and commands" row.

## Why

The menu had grown a hard-coded list and talked to the note editor through two window events. A registry makes each feature one entry, and page-offered context commands remove the need for a role lookup in a menu that is mounted once for the whole app. See ADR 0031 and spec 11 §0 (reality check) and §11 (as built).

## What was deferred

- **Task → "Share project…"**: the task page has no share control to hand off to; add it with a project share button on the task page.
- **Settings → Devices** and the account pages: they arrive with feature 12 (one Navigate entry each).
- **In-menu template picker**: the shared template dialog is still used (see ADR 0031).
- Real-model and real-device checks: none (mock only).

## Related files

- `src/lib/commands/{types,registry,navigate,create,ai,automate,context,match,recents,route}.ts`: the registry and its pure helpers.
- `src/components/command/command-menu.tsx`: renders groups, `>` mode, second steps, recents; `command-steps.tsx` (pick and input steps); `command-actions.ts` (create canvas, template, automation); `page-commands.ts` (`usePageCommands`, `runPageCommand`); `open-commands-row.tsx` (More page).
- `src/components/canvases/draw-with-ai-host.tsx`: the diagram dialog opened by event; `DrawWithAiDialog` gained `initialPrompt`.
- `src/lib/shortcuts.ts`: `SINGLE_KEY_SHORTCUTS` + `isShortcut` (bound by `AppShortcuts`, displayed by rows). The two note events are removed.
- `src/actions/automations.ts`: `listAutomationPicks` (limit 20, own automations, for run / enable / disable).
- `src/components/workspace/workspace-context.tsx`: `commandFeatures {sharing, mcp, calendar}` and `pendingApprovals`.
- Page hooks: `note-editor.tsx`, `sharing/share-dialog.tsx`, `notes/linked-tasks.tsx`, `comments/comments-section.tsx`, `tasks/{related-notes,linked-canvases}.tsx`, `canvases/{canvas-page,canvas-tasks-button}.tsx`.
- Tests: `tests/unit/commands.test.ts`, `e2e/commands.spec.ts`.

## Hand-off notes

- **A new feature adds a command in its area file** (and a handler on its page if it is a context command). Command ids are stable: recents are stored by id; never rename one. A unit test checks ids, hrefs, action/picker/page ids, and that every sidebar page has a command.
- `when` is availability only. Every command goes through an existing action that checks access on the server.
- Context commands exist only while the page is mounted; the last mounted wins. Add the id to `PAGE_COMMAND_IDS` and a row in `context.ts`.
- The page-command handler runs 60 ms after the menu closes so Radix's focus return does not steal focus from a dialog the page opens.
- Old tests rely on: "Quick actions" heading, option names (New task, New note, Journal: today's entry, New journal entry, Write a note with AI, Record a voice capture…), and Capture to Inbox being the first row for a typed query that matches no command.
- Features 12 and 13 add their own entries (Devices, export, deletion are deliberately not commands: §9).
