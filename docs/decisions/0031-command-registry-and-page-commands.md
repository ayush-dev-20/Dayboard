# 0031. Command center: one typed registry, and pages offer their own context commands

**Status:** Accepted
**Date:** 2026-12-17
**Phase:** V3

## Context

The command menu (⌘K) had grown a hard-coded list: five quick actions plus about eight more items written inline in `command-menu.tsx`, with the note commands behind a URL regex and talking to the editor through two window events. V3 feature 11 asks for one door to everything: navigate, create, AI, automation and "what can I do on this page". Two pieces of the spec do not fit the code as it is: it wants commands to depend on the person's **role** on the current item (the menu is mounted once in the shell and cannot know it), and it wants Share, Comments, Link a task and the like to run from the menu while their state lives privately inside the page's components.

## Decision

- **One registry** in `src/lib/commands/`: pure data (`Command` with a stable kebab-case id, title, keywords, group, icon, optional `when`, and a `run` that is a `href`, a named `action`, a `pick`, an `input` or a `page` command). Each area contributes its own file (navigate, create, ai, automate, context). The menu knows none of them. Availability (`when`) is never authorization; every command still goes through an existing server action that checks access.
- **Pages offer their own context commands.** A page (or the component that owns the control) calls `usePageCommands({ share, comments, ... })` with a handler only for what the person can do there right now. The menu lists exactly those, and calls the handler. This replaces the spec's `role` field: a viewer's read-only note never registers Share or Archive, so it never offers them, with no per-page role lookup in the menu and nothing fired at a page that is not there. The handler opens the control the page already has (its dialog, popover or panel) or calls the same function its own button calls.
- **Own small matcher.** `matchCommands` scores title and keyword matches in pure code. cmdk's filter stays off, because search hits are filtered by the server and must keep their order.
- **Second steps in the same dialog** for automations (a picker over `listAutomationPicks`, at most 20, scoped to the person) and for free text ("Do this for me…", "Draw a diagram with AI…"). Esc and Backspace-on-empty go back one step.
- **Two dialogs stay as they are.** The template picker and the Draw with AI dialog are shared with other pages and have their own tests, so the menu closes and opens them through an event (`openTemplatePicker`, `openDrawWithAi`) instead of re-implementing them as steps. Dialogs are never nested.
- **"Do this for me…" only pre-fills.** It opens `/assistant?mode=run&goal=…`; nothing runs until the person starts it there (feature 09).
- **Recents** are the last five command ids in `localStorage`, cleaned on read (unknown ids dropped), failing quietly. No server copy, no analytics.
- **Shortcuts have one table** (`SINGLE_KEY_SHORTCUTS` in `lib/shortcuts.ts`). `AppShortcuts` binds from it and rows display from it, so they cannot disagree.

## Alternatives considered

- **A `role` in the command context, resolved by the menu:** needs a per-page access lookup, or a new endpoint the spec says not to add, and still cannot reach private page state.
- **Window events for every context command (as Copy note used):** nothing tells the menu whether a page is listening, so a viewer's page would list commands that do nothing.
- **Re-build the template picker and the diagram dialog as menu steps:** duplicates two tested dialogs and breaks tests that must pass unchanged.
- **cmdk's built-in filter:** reorders server hits and is harder to test.

## Consequences

- A new feature adds commands in one place, and a page that gains a control adds one handler.
- The two old note events (`COPY_NOTE_EVENT`, `EXPORT_NOTE_EVENT`) are gone; the editor registers direct handlers.
- Context commands exist only while their page is mounted, so a peek dialog over a list offers its own, and the most recently mounted page wins.
- Settings → Devices and the account pages arrive with feature 12, one entry each.
