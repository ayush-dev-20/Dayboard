# Feature: Comments, mentions and notifications

**Phase:** V3 (feature 06)
**Status:** Done for slices A, B and C of the spec, with the gaps below. Threads on notes (a block or the whole note) and on tasks (the whole task), mentions, the bell and notification list, the optional mention email, links to a comment, and "Create task" all work. Anchored comments on a task's _description_ and comment search are not built.
**Date:** 2026-12-16

## What was built

- **Tables** (migration `0028`): `comment_threads` (owner, target note or task, optional `anchor_block_id` and `anchor_quote`, status, who and when resolved), `comments` (plain text with `@[user-id]` tokens, derived `mentions`, `system` for "Task created", soft delete), `notifications` (ids only, one per person per comment), and `user_preferences.email_on_mention` (off). Migration `0029` adds delete triggers on `notes` and `tasks` so a thread goes when its item is deleted for good by any path; Trash keeps threads (reads join to the live item).
- **Service** (`src/modules/comments/service.ts`, actions in `src/actions/comments.ts`): `listThreads`, `getThread`, `createThread`, `replyToThread`, `editComment`, `deleteComment`, `resolveThread` / `reopenThread`, `listMentionable`, `createTaskFromThread`. Access is the permissions module: owner, editor and commenter comment, a viewer reads (`UNAUTHORIZED` on a write), a stranger gets `NOT_FOUND`. Authors edit and delete their own; the item's owner deletes any; resolve and reopen are open to anyone who can comment. A deleted comment with replies reads "Comment deleted"; one with none is removed, and a thread left with nothing goes with it. Limits: 30 comments a minute per person, 1,000 per item. A journal entry or an item in Trash takes no comments.
- **Mentions:** `@` in the box offers only `peopleWithAccess` (`src/modules/permissions/editors.ts`: the owner and every grantee through the item, its project or a note above it). A mention of anyone else is refused ("Share this with them first"); a mention never grants access.
- **Notifications** (`src/modules/comments/notifications.ts`): created in the comment's transaction. Each mentioned person gets `COMMENT_MENTION`; people who wrote in the thread `COMMENT_REPLY`; the owner `COMMENT_ON_YOUR_ITEM`; one per person (the strongest), never to the author, only to people who still have access. Feature 04's invite, role change and removal add `SHARE_INVITE`, `SHARE_ROLE_CHANGED` and `SHARE_REMOVED`. The list loads titles fresh and applies the access check, so a person whose access ended sees "No longer available" and no link. 90-day retention is a lazy delete on read.
- **Email** (`mentionMessage`): only for `COMMENT_MENTION`, only when the person turned it on (Settings → Account), at most one per 10 minutes, naming the actor and the kind (note or task) with a link `…?comment=<id>`; no text and no title.
- **UI:** `CommentsSection` (threads, resolved folded under "Show resolved", reply, edit, delete, Resolve / Reopen, Create task, a polite "New comment from X" at most every 10 s, refresh on focus and every 30 s) in the task detail and in the note's panel (`NoteCommentsPanel`: docked on wide screens with nothing dimmed, a bottom sheet on a phone). `CommentBox` is a plain textarea with `@` suggestions and Ctrl/Cmd+Enter. The bell (`components/notifications/notification-bell.tsx`, in the top bar): unread count as text capped "9+", polled every minute by `GET /api/notifications/unread-count`, a popover with Today and Earlier, unread marked with a dot and bold, Mark all read. `?comment=<id>` on a note or a task opens the thread, scrolls to it and outlines it for 2 seconds.
- **Block ids** (`src/lib/editor/block-ids.ts`): the Unique ID extension (3.31.4) numbers paragraphs, headings, list and task items, quotes, code, callouts, toggles and tables (`blockId`). `sanitizeDoc` keeps a valid id on those types only. The editor does not save when numbering is all that changed (`onUpdate` compares the document with the one before the transaction, ignoring ids), so opening an old note does not bump it; a comment started on a block first saves the note (`saveBeforeComment`). In live editing (feature 05) remote updates are not numbered again.
- **Anchoring:** a `BlockComments` extension (`components/editor/blocks/block-comments.ts`) draws a count marker (a button, "2 comments") in the margin, and offers **Comment** in the block handle menu, in the selection menu, and as `Ctrl/Cmd+Alt+M`. A reader who cannot edit starts a thread with "Comment on selected text" in the panel. A thread whose block is gone reads "The text this was about was removed" with its saved quote.
- **Task access for collaborators (not in the spec):** a collaborator could not open a task at all. `/tasks/[id]` and the project page's `?task=` panel now read through the person's access; viewers and commenters get a read-only task (a disabled fieldset) with live Comments, editors can edit, and what is the owner's alone (reminders, linked notes and canvases, tags, files, AI, Trash) is hidden. The title controls in task rows and view cards are links with `role="button"` (so they work inside a disabled fieldset); they are `draggable={false}` so board drags still work.
- **Tests:** unit `block-ids` and comment rules (14), `comments-privacy` (3); integration `comments` (11) and `comments-notifications` (7); `e2e/comments.spec.ts` (4: a task thread with three roles, a paragraph thread with a marker and a detached block, a mention to the bell with Create task, the settings switch).

## Why

People who share a project need to talk about the work without leaving it, and to be told when it matters. Plain text threads with block anchors keep it simple; storing no text in notifications or emails keeps private content out of every channel except the comment itself.

## What was deferred

- **Anchored comments on a task's description** (the editor extension is generic; the description editor does not load it yet), and a comment on a table cell (the table is the block).
- **Comment search** (spec §7): comment text is not in search results. Shared items are not in the main search at all (feature 04), so it needs that first.
- **The `comments-changed` stateless message** from the collaboration service: threads refresh on focus and every 30 s.
- A person with only a **note-level share and no project** who turns a thread into a task gets the task in their own workspace, unlinked (the note is not theirs). A commenter cannot create tasks (`create` is an editor right), so "Create task" is shown to owners and editors only.
- **Not checked:** Axe on the panel and the bell, 360 px layouts, dark mode screenshots, a real phone. The keyboard path was exercised only through the shortcut and the suggestion list.
- Old notes get block ids when an editor opens them; a commenter on a note nobody has opened to edit can only comment on the whole note (they are told).
- **Migrations `0028` and `0029`** are applied to dev, test and production (production on 2026-12-17, at the user's request). The app code for this feature is not deployed until it is committed and pushed.

## Related files

- `src/db/schema/comments.ts`, migrations `0028`, `0029`.
- `src/modules/comments/{service,notifications}.ts`, `src/actions/comments.ts`, `src/lib/comments/{rules,dto}.ts`, `src/lib/validations/comments.ts`, `src/app/api/notifications/unread-count/route.ts`, `src/lib/email/templates.ts` (`mentionMessage`), `src/modules/permissions/editors.ts` (`peopleWithAccess`).
- `src/components/comments/*`, `src/components/notifications/notification-bell.tsx`, `src/components/settings/mention-email-setting.tsx`.
- Editor: `src/lib/editor/{block-ids,schema}.ts`, `src/components/editor/{extensions.ts,rich-text-editor-inner.tsx,toolbar.tsx,blocks/block-comments*.ts,blocks/block-handle.tsx}`, `src/components/notes/note-editor.tsx`.
- Tasks: `src/components/tasks/{task-detail,task-detail-sheet,task-detail-page,task-row,use-open-task}.ts*`, `src/components/views/item-parts.tsx`, `src/app/(app)/tasks/[id]/page.tsx`, `src/app/(app)/projects/[id]/page.tsx`.
- Tests: `tests/unit/{block-ids,comments-privacy}.test.ts`, `tests/integration/comments*.test.ts`, `e2e/comments.spec.ts`.

## Hand-off notes

- **New editor tests that compare documents** should create the editor with `createExtensions("", { interactive: false, blockIds: false })` and strip the empty ids the editor reports (`withoutEmptyBlockIds`); saved notes now carry `blockId`, so an end-to-end comparison must delete `attrs.blockId` first (see `e2e/clipboard.spec.ts`).
- **A new block type that comments can point at** goes in `BLOCK_ID_TYPES`; a type that must not (a table cell) stays out.
- **A thread's item is checked on every call** (`requireAccess(..., "comment")`, `assertLive`); do not add a path that reads `comments` by thread id without it. The AI does not read comments (a test enforces it).
- Related: `permissions-and-sharing_v3.md` (roles, `peopleWithAccess`), `realtime-collaboration_v3.md` (block ids and the shared document), `tasks-and-todos_v1.md`, `editor-blocks-and-lists_v2.md`, `clipboard-fidelity_v2.md`, `push-notifications-and-reminders_v2.md` (the V2 reminder bell on Today is separate).
