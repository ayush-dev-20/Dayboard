# Feature 06 — Comments, Mentions & Notifications (V3)

> **Build position: sixth V3 feature** (V3 plan phase 4). Depends on feature 04 (who may comment). It works with or without live editing (05). Behaviour is in V3 product spec §9. Where this doc is more detailed, this doc wins for this feature.

## 0. Reality check (2026-12-16)

Checked against the code and `agent_docs/` (permissions and sharing, real-time collaboration, editor blocks, clipboard fidelity, tasks and todos, push notifications and reminders, nested notes, background jobs) before building. Every "Action" is the builder's proposal and can be vetoed.

| Spec says | What the project has | Action |
|---|---|---|
| "Comments on tasks ... the Comments section sits under the description in the detail panel and page", viewers and commenters see threads | **A collaborator cannot open a task at all today.** `getTaskDetail(userId, id)`, `/tasks/[id]` and the docked panel (`?task=` on `/tasks`, `/today`) are owner-scoped; feature 04 left tasks "worked on from the project page" and the project page's rows open the owner-only panel. A commenter on a shared project gets `NOT_FOUND` on any task | Slice A first makes the task detail **access-aware**: `/tasks/[id]` and a docked panel on `/projects/[id]` read through `readAccessFor("TASK")` (the owner's rows, the person's role). Viewers and commenters get it read-only (the `fieldset disabled` pattern from the project page), editors edit; only the Comments section is live for a commenter. This is the one piece of work the spec does not mention and is the largest part of slice A |
| "`notifications` (new)" with kinds `COMMENT_*` and `SHARE_*` | V2 feature 14 owns `push_subscriptions`, `notification_preferences` (per **push category**), `task_reminders` and `notification_log` (a delivery log, no text). No table named `notifications`; a bell count already exists on the Today nav item for reminders | New table `notifications` as specced (the in-app list). It does not replace the reminder banner or the V2 tables. The bell is a new top-bar control and the reminder count stays on Today. "Notifications" in Settings stays the push page; the mention email switch goes to Settings → Account as the spec says |
| "Email for `COMMENT_MENTION`, off by default, per-person setting" | `user_preferences` already took four push columns in migration 0018; `notification_preferences` is keyed by the fixed push categories (`NOTIFICATION_CATEGORIES`, a check) | One column `user_preferences.email_on_mention boolean default false` (the 0018 precedent), not a new category (a category would show up in the push settings UI). Email through the `EmailSender` with a new template (`mention`); 10-minute limit counted from `notifications` rows with `emailed_at` |
| "`@tiptap/extension-unique-id` ... install the release that matches 3.31.4" | 3.31.4 exists (peers `@tiptap/pm`, `@tiptap/core` at 3.31.4; depends on `uuid`). Nothing in the editor has block ids. `sanitizeAttrs` (`lib/editor/schema.ts`) returns only whitelisted attributes per node type, so an unknown `blockId` is **dropped** on save | Add the extension to `createExtensions` for paragraph, heading, list item, task item, blockquote, code block, callout, toggle and table (the spec lists "block nodes"; this list is the proposal). `sanitizeNode` keeps `blockId` matching `/^[A-Za-z0-9_-]{8,36}$/` on those types only. Existing notes get ids on the next editor save; a thread can only anchor to a block that has one |
| "Block ids ... ignore in copy/paste and clipboard output" | Clipboard output is Dayboard's own (clean HTML, Markdown, lossless flavour; V2 feature 02) with a scrub that accepts a node-type list; the text projection (`projectDoc`, `lib/editor/projection.ts`) reads text only | The Unique ID extension renders `data-block-id` into HTML by default: turn that off (`renderHTML` empty) so no flavour carries it, and have the lossless flavour strip `blockId` on read (a pasted copy must get a new id, never a duplicate). Re-run the clipboard tests |
| "Works with or without live editing (05)" and a stateless `comments-changed` message | Feature 05's service exists (`src/collab/service.ts`) with no stateless channel. Two clients assigning ids concurrently in one Yjs document may race (each fills the missing `blockId` of a block it did not create) | Ids are assigned by `UniqueID` locally and replicated like any attribute; the round trip test over every node type gets `blockId` added. **A race can give one block two ids that merge as "last writer wins", never two threads on one block**, so a thread anchored to the losing id would detach (shown with its quote). Accepted for this feature; the `comments-changed` message is **not built** (the 30 s refresh and focus refresh cover it) |
| "`requireAccess(…, "comment")`" and "mentions search only people who have access" | `POLICY` has `comment` for EDITOR and COMMENTER on NOTE and TASK; no reverse "who has access to this item" query except `noteEditorIds` (editors only) | Add `peopleWithAccess(type, id)` next to `noteEditorIds` (`src/modules/permissions/editors.ts`): the owner plus every grantee (any role) through the item, its project, its note ancestors; excludes Trash and journal entries. Used by mentions, notification recipients and thread participants |
| "Notifications are created in the same transaction as the comment; `comment.created` when feature 07 exists" | Feature 07 (events/outbox) is not built; mutations take an executor (`inTransaction`) | `createComment` writes the comment, the thread's `last_comment_at` and the notifications in one transaction. When 07 lands the notification creation moves behind the event |
| "Rate limit 30 comments per person per minute and 1,000 per item" | No shared rate-limit module; feature 04's invitation limits are counted from the table | Same approach: count rows in `comments` by `author_id` in the last minute and by thread target. `RATE_LIMITED` |
| "Comments follow their item into Trash and back", "owner's deletion removes their threads" | `comment_threads.owner_id` cascades from `user`; threads point at notes and tasks by id with no foreign key (two targets) | Reads join to the live item (`deleted_at is null`), so Trash hides threads and a restore brings them back with no write. Permanent delete of a note or task removes its threads in the same transaction (`permanentlyDeleteNote`, `permanentlyDeleteTask`, the Trash purge) |
| "Search: comment text included (type Comment)" | One keyword search module (`db/queries/search.ts`) with a typed hit list; shared items are not in it (feature 04 left them to the Shared page) | **Not in slice A to C.** Comment text on items the person owns could be searched, but shared ones would need the shared-search work feature 04 deferred. Recorded as a gap rather than half-built |
| "The AI does not read comments" | The assistant's tools and prompts read notes, tasks, projects only | Nothing to do; a test asserts no assistant tool selects from `comments` |
| "Block handle menu and selection menu entry points; `⌘/Ctrl+Alt+M`" | `block-handle.tsx` and the selection `Toolbar` exist (V2 feature 01 and 07) and take their items from code, not a registry for the handle; `AskAboutMenuItem` shows the pattern for a menu item that talks to a side panel | Add the **Comment** item to both through one `commentOnBlock(editor, pos)` helper; keyboard shortcut as a Tiptap extension keymap. The panel opens through a small store (like `note-events`) |
| "Panel is a bottom sheet on a phone; bell is a sheet on a phone" | `components/ui/sheet.tsx` (side sheets) and `popover.tsx` exist; the note page hides the top bar on phones (`isNoteEditorPath`) | Panel uses `Sheet` (right on desktop, bottom on phones). The bell goes in `TopBar` on every page except the full-screen note on a phone, where the Comments button in the note header covers it |
| Account deletion ("Former member") | Feature 12 not built; `author_id` is `on delete set null` | Same as feature 04: the rule is in the foreign key and a test; the label "Former member" is the fallback name in every list |

**What already exists that we reuse (do NOT rebuild):** `resolveAccess` / `requireAccess` / `ownerFor` / `readAccessFor` (`modules/permissions`), `noteEditorIds` (the shape for `peopleWithAccess`), `UserAvatar` and `presenceColor`, `EmailSender` and `src/lib/email/templates.ts`, `ConfirmDialog`, `Sheet`, `Popover`, the project page's read-only `fieldset`, `useOpenTask` and `TaskDetailSheet`, `RichTextEditor`'s node ids hook points (`createExtensions`), `sanitizeDoc`, the clipboard scrub, the job system's `maintenance.*` handlers (notification pruning), `audit_log` (not used), the polite live region used by `LivePresence`. **Dormant seams:** `notification_preferences` and the Settings → Notifications page are push-only, leave them alone; `ProjectRef.shared` / `shareContext` give "who owns this item" for the owner name on a comment's item.

**No existing comment code:** `grep -ri "comment_threads\|createThread"` finds nothing; `POLICY` already has the `comment` action for the roles.

**Order of work (proposed), as the spec says, with slice A starting with the task-access change:** A (tables; actions; access-aware task detail; Comments section on tasks; resolve), B (block ids; anchored comments on notes and task descriptions; panel; entry points), C (mentions; notification centre and bell; email; links; make a task). Each slice leaves the app runnable.

---

## 1. Scope

- **Threaded comments** on notes (anchored to a block or on the whole note) and on tasks (on the whole task or on a block of its description).
- **Reply, edit, delete, resolve and reopen.**
- **Mentions:** `@name` in a comment notifies a collaborator.
- A **notification centre**: a bell in the top bar, an in-app list, read/unread, and optional email for mentions.
- **Links** to a comment and to its block, and a way to turn a thread into a task.

Reuses: feature 04 (`requireAccess`, the people who have access), the editor's block handles (V2 feature 01), the `EmailSender`, `audit_log` (not used for ordinary comments), the V1 error model, the `TaskRow`/note detail layouts, the shared picker list for `@`.

Packages: `@tiptap/extension-unique-id` (MIT; 3.32.0 on npm when this was written, and it pins `@tiptap/core` to its own version, so install the release that matches the repo's exact Tiptap pins, 3.31.4 today) for stable block ids. No other.

Source spec sections: V3 product §9, UI/UX spec §5, technical spec §5 (`comment.created`), `../Agent.md` §3 and §10.

### Order of work

| Slice | Content | Visible result |
|---|---|---|
| **A** | Tables, actions, task comments (whole-task), the Comments section on tasks, resolve | People can discuss a task |
| **B** | Block ids, anchored comments on notes and task descriptions, the side panel, selection and handle entry points | People can discuss a paragraph |
| **C** | Mentions, notification centre, email option, links, "make a task" | People are told when it matters |

---

## 2. Data model

### `comment_threads` (new)

| Column | Notes |
|---|---|
| `id` | uuid PK |
| `owner_id` | uuid FK → user, cascade: the item's owner (the workspace the thread belongs to) |
| `target_type` | enum `NOTE`, `TASK` |
| `target_id` | uuid (checked by the server) |
| `anchor_block_id` | text NULL: the stable id of a block in the note or task description; NULL = the whole item |
| `anchor_quote` | text NULL, ≤ 200 chars: the block's text when the thread began, so a thread still makes sense if the block is deleted or edited |
| `status` | enum `OPEN`, `RESOLVED` |
| `resolved_by`, `resolved_at` | |
| `created_by`, `created_at`, `updated_at`, `last_comment_at` | |

Indexes: `(target_type, target_id, status)`, `(owner_id, last_comment_at DESC)`.

### `comments` (new)

`id`, `thread_id` (cascade), `author_id` (set null on account deletion, shown as "Former member"), `body` text ≤ 2,000 (plain text with mention tokens `@[uuid]`, rendered as names), `mentions` uuid[] (derived on the server from the tokens, each checked to have access), `edited_at`, `deleted_at` (a deleted comment with replies shows "Comment deleted"; one with none is removed), `created_at`. Index `(thread_id, created_at)`.

### `notifications` (new)

`id`, `user_id` (cascade), `kind` (`COMMENT_MENTION`, `COMMENT_REPLY`, `COMMENT_ON_YOUR_ITEM`, `SHARE_INVITE`, `SHARE_ROLE_CHANGED`, `SHARE_REMOVED`), `thread_id` NULL, `comment_id` NULL, `resource_type`, `resource_id`, `actor_id` NULL, `created_at`, `read_at`. **No comment text or titles are stored in the notification**: the list loads them fresh and applies access checks, so a revoked person sees "No longer available". Index `(user_id, read_at, created_at DESC)`. Retention 90 days (job when the worker exists; until then a lazy delete on read).

### Stable block ids

Notes and task descriptions get a `blockId` attribute from the Unique ID extension on block nodes (paragraph, headings, list items, callouts, toggles, table cells excluded: the table node). Existing documents have none; ids are assigned the next time the document is saved in an editor (a one-off, harmless attribute add) and **always before a thread can anchor to a block**. `sanitizeDoc` keeps `blockId` as a string matching `/^[A-Za-z0-9_-]{8,36}$/` and drops anything else. The text projection ignores it. Copy/paste and clipboard output ignore it (V2 feature 02 tests re-run).

If the anchored block is deleted, the thread becomes **detached**: still listed, labelled "The text this was about was removed", with the saved quote.

---

## 3. Who can do what

From feature 04's policy: **commenter, editor and owner** may comment; viewers may not. Authors edit and delete their own comments; the item's owner may delete any comment on their items. **Resolve and reopen** are open to anyone who can comment. Everything is checked on the server by `requireAccess(…, "comment")`; a person without read access gets `NOT_FOUND`.

Mentions: `@` in the comment box searches **only people who have access to this item** (owner and grantees). A mention of someone without access is refused ("Share this with them first" shown to the owner as a link to the share dialog). A mention never grants access.

---

## 4. Server contract

Actions in `src/actions/comments.ts` (each `requireUser()`, Zod input in `src/lib/validations/`, `runAction`):

| Action | Purpose |
|---|---|
| `createThread({ targetType, targetId, anchorBlockId?, anchorQuote?, body })` | Creates the thread and its first comment; rate limit 30 comments per person per minute and 1,000 per item |
| `replyToThread({ threadId, body })` | |
| `editComment({ id, body })`, `deleteComment({ id })` | Author (delete: author or owner) |
| `resolveThread({ id })`, `reopenThread({ id })` | |
| `createTaskFromThread({ threadId, title? })` | Creates a task (title defaults to the first 80 characters), links it to the note (for note threads) with the existing `linkTaskNote`, and posts a system reply "Task created" with a link. Needs `create` on the project when the item is in one |
| `markNotificationsRead({ ids \| all })` | |

Queries: `listThreads(target, { status?, cursor })` (OPEN first, then RESOLVED, newest activity first), `getThread`, `listNotifications({ cursor, unreadOnly })`, `countUnread()`, `listMentionable(target, query)`.

Route Handler: `GET /api/notifications/unread-count` (cheap, used by the bell; see §6).

**Domain events:** `comment.created` is emitted when feature 07 exists. Until then notifications are created directly in the same transaction as the comment, so the later move to events changes where they are created and nothing else.

**Notification rules:** a comment notifies (a) each mentioned person, (b) the item's owner if they are not the author (`COMMENT_ON_YOUR_ITEM`), (c) people already in the thread (`COMMENT_REPLY`). One notification per person per comment (the strongest kind wins). Nobody is notified of their own comment. Sharing events from feature 04 (`SHARE_INVITE`, role changed, removed) use the same table.

**Email:** `EmailSender` message for `COMMENT_MENTION` only, **off by default**, per-person setting in Settings → Account ("Email me when I'm mentioned"). The email names the actor and the kind of item, with a link; **no comment text and no titles**. Rate limit: one email per person per 10 minutes (further mentions are batched into the notification list only). Push delivery is added by V2 feature 14 through the same `notifications` table when that exists.

---

## 5. Anchoring entry points (UI)

- **Block handle menu** (V2 feature 01's handle): **Comment** on that block.
- **Selection menu:** a **Comment** button on selected text (the block containing the selection is the anchor; the selected text is the `anchor_quote`).
- A block with threads shows a small count marker in the right margin (text "2", with an accessible name "2 comments"); clicking it opens the thread in the panel. Resolved threads show nothing in the margin.
- **Keyboard:** `⌘/Ctrl+Alt+M` adds a comment on the current block; the margin markers are buttons in the tab order; the panel is a landmark region.
- Task detail has a **Comments** section (whole-task threads) and the description supports the same block comments.

---

## 6. UI

### The panel

- **Notes:** a **Comments** button in the note header (with the open count) opens a right-hand panel (a bottom sheet on a phone). Tabs: **Open** and **Resolved**. Each thread: the quote (for anchored threads), comments with author name, time and a `…` menu (Edit, Delete, Copy link), a reply box, **Resolve / Reopen**, **Create task**. Clicking a thread scrolls to and highlights its block for 2 s (no highlight animation under reduced motion; a static outline instead).
- **Tasks:** the Comments section sits under the description in the detail panel and page.
- Read-only roles see threads and no reply box ("You can view comments, not add them").
- The comment box is a plain textarea with `@` suggestions (shared picker list), `⌘/Ctrl+Enter` to send. No rich formatting, no attachments, no emoji picker in this feature.
- **Refreshing:** while the panel is open it refreshes on focus and every 30 s. When the note is live (feature 05), the collaboration service also sends a *stateless* message `comments-changed` to the open document so threads update at once. No other real-time channel is added.
- **Deep links:** `?comment={commentId}` on a note or task address opens the panel on that thread; access is checked before anything is shown.

### The notification centre

- A **bell** in the top bar (all sizes; on a phone, in the top bar of the main screens) with an unread count badge (text, capped "9+"), polled every 60 s while the tab is visible and on focus. It opens a popover (a sheet on a phone): grouped Today / Earlier, each row "Rahul mentioned you in *Client notes*" with the time, unread marked with a dot **and** bold text. Click opens the target and marks it read. **Mark all read.** Empty: "You're up to date."
- A removed or revoked target reads "No longer available" and is not clickable.
- Settings → Account gains the email toggle (§4). No push settings here (V2 feature 14).

### Accessibility

Panel and popover are labelled regions; the unread count is in the button's accessible name ("Notifications, 3 unread"); new comments from others are announced politely at most once per 10 seconds ("New comment from Rahul"); mentions in text have the name as readable text; resolved state is text, not colour.

---

## 7. Rules

- **Server-side access on every call;** comments are never visible to someone who cannot read the item.
- **Comments are plain text,** stored and rendered as text (no HTML, no Markdown, no links turned into elements). URLs are shown as text.
- **No private text in notifications, emails, logs or the audit trail.**
- **The AI does not read comments** in this feature (not in the assistant's tools, not in prompts).
- **Deleted accounts:** an author's comments stay, shown as "Former member", unless they were the only content of a thread the owner deletes; the owner's deletion removes all their threads.
- **Trash:** comments follow their item into Trash and back; permanent deletion removes them.
- **Block ids never leak** into exports or copied text.
- **Search:** comment text is included in search results (type "Comment", opens the thread) only for people who can read the item, filtered before ranking (technical spec §10).

---

## 8. Tests

**Unit**: mention parsing and the derived `mentions` array; length and rate limits; `sanitizeDoc` keeps valid `blockId` and drops bad ones; the text projection and clipboard output exclude block ids; notification de-duplication (strongest kind wins; author never notified); the anchor-detached rule.

**Integration** (real database)
- Matrix with feature 04's roles: owner, editor, commenter can comment; viewer `UNAUTHORIZED`; stranger `NOT_FOUND` on every action and on `listThreads`, `getThread`, deep links, notifications and search.
- Authors edit/delete only their own; the owner deletes any; resolve/reopen by commenters.
- Mentions: only people with access can be mentioned; a mention never grants access; mentioned person gets exactly one notification; revoked person sees "No longer available".
- Thread on a deleted block is detached with the saved quote; trashing and restoring an item brings its threads back.
- `createTaskFromThread` creates and links the task and posts the system reply, once.
- Email: off by default; on sends no comment text; the 10-minute limit holds.
- Existing documents without block ids get them on save; the V2 clipboard and projection tests still pass.

**E2E** (two contexts)
1. Editor comments on a paragraph; the owner sees the marker, opens the thread, replies, resolves; the editor sees it resolved.
2. `@` suggests only people with access; a mention shows in the other person's bell; clicking it opens the thread highlighted.
3. A viewer sees comments, has no reply box.
4. Comment on a task; reopen; make a task from a note thread.
5. Delete the anchored paragraph: the thread is detached with its quote.
6. Axe on the panel and bell, light and dark; 360 px; keyboard path; reduced motion.

---

## 9. Definition of done

- [x] Threads on notes (block and whole) and tasks, with reply, edit, delete, resolve and reopen
- [x] Mentions only reach people with access; notifications are correct, de-duplicated and free of private text
- [x] The bell, list, mark-read and the optional mention email work; the email contains no text or titles
- [x] Block ids are stable, valid, excluded from copy/export/search text, and old notes are upgraded on save
- [x] Every path is access-checked; the role matrix passes; a viewer cannot comment
- [x] Links to a comment open the right thread only for people with access
- [~] Polite announcements and reduced-motion styles are in; Axe, 360 px and a full keyboard path were not checked
- [~] `lint`, `typecheck`, `test`, `test:integration`, the desktop `test:e2e` run and `build` pass (the E2E build runs inside Playwright); the phone project was not run
- [x] `agent_docs/comments-and-mentions_v3.md` written and indexed; an "As built" section here lists every deviation

---

## 10. Out of scope (this feature)

- Rich text, attachments, reactions or emoji in comments; edit history of comments.
- Comments on projects, canvases, journal entries, templates or individual table cells.
- Suggestions or review mode; assigning a comment to a person.
- Real-time comment typing indicators; a general real-time channel.
- Push notifications and email digests beyond the mention email (V2 feature 14 adds push).
- AI summaries of threads.

---

## 11. As built (deviations from this document)

- **Task access.** A collaborator could not open a task, so slice A first made `/tasks/[id]` and the project page's `?task=` panel read through the person's access (read-only for viewers and commenters). The title controls in rows and cards became links with `role="button"` so they work inside a disabled fieldset.
- **Block ids are not saved on open.** The editor compares the document with the one before each transaction (ignoring ids) and skips the save when only ids were added; a comment started on a block saves the note first.
- **Types numbered:** paragraph, heading, list item, task item, blockquote, code block, callout, toggle, table. Margin markers are not drawn on tables.
- **Create task** is shown to owners and editors (the project's `create` right); a commenter cannot create items.
- **Notifications** also cover `PROJECT` resources (feature 04's sharing events). `SHARE_INVITE` opens the Shared page and names no title.
- **Email setting** is a column on `user_preferences`, shown in Settings → Account ("Notifications by email").
- **A trigger migration (`0029`)** deletes a note's or a task's threads when it is deleted for good.
- **Not built:** comments on a task's description, comment search, the stateless `comments-changed` message, Axe and 360 px checks.
