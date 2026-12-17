# Feature: Note export (Markdown file and PDF)

**Phase:** V3 (a small request outside the numbered features; no spec file)
**Status:** Done
**Date:** 2026-12-17

## What was built

- **Download as Markdown:** in a note's "More actions" menu and the command menu (on a note). The file is made in the browser from the document on screen, with the same serialiser as "Copy as Markdown", so the title leads as `# Title` and headings, lists, task lists (`- [x]`), code fences, tables and links keep their structure. The name is the note's title with characters a file system refuses removed (`Release: plan / v2` becomes `Release plan v2.md`; empty becomes `Untitled note.md`).
- **Export as PDF:** the same two places. It saves the note first, then opens `/print/notes/[id]` in a new tab. That page draws the note with the real editor in read-only mode (so headings, lists, task checkboxes, tables, callouts, code, images and toggles look as they do on screen), without the app around it, in light colours, and opens the browser's print dialog when the editor and its images are ready. The person chooses "Save as PDF". The text in the file is real and selectable, and the tab's title is the note's, so the PDF is named after it.
- **Print styling** (`src/styles/globals.css`, "A note on paper"): A4/Letter margins, 11 pt body, headings never alone at a page foot, code, quotes, callouts, table rows and images kept whole, long code lines wrap, toggles print open, the toolbar and toasts are hidden, colours are kept (callouts, code boxes).
- **Access:** the print page uses the note page's check (`readAccessFor`), so anyone who can read a note can print it (viewers and commenters too), and a stranger or a bad id gets the normal 404. Signed out goes to sign-in and back (`/print` is in the proxy's protected list).

## Why

People want their notes outside Dayboard: a plain file for other tools, and a document to share or keep. The editor already had a Markdown serialiser and a read-only mode, so both exports reuse them instead of adding a converter.

## Decision: no PDF library

PDFs come from the browser's print engine, not from a package. A client-side generator (jsPDF, html2canvas) either draws a picture of the page (no real text) or needs hundreds of lines of layout code for tables, nested lists and callouts; a server one (Puppeteer) cannot run on Vercel. Print gives real text and the editor's own structure for no dependency. The cost is that the person picks "Save as PDF" in the print window. No ADR: the stack did not change.

## What was deferred

- **A one-click PDF download** with no print window. It would need a PDF library or a headless browser (an ADR, and a host that can run one).
- **Export of a whole project, a selection, or many notes at once**, and a zip with images for the Markdown file. Images and files in Markdown come out as the serialiser writes them today (not downloaded).
- **Comments** are not in either export.
- **Page header and footer** (URL, date) are the browser's own setting in its print window; the page cannot turn them off.
- **Live notes** (feature 05): the print page reads the saved note. The collaboration service writes the saved copy shortly after the last edit, so the PDF of a note being edited live right now can be a few seconds behind. The Markdown file comes from the editor and is current.
- Not tested: the print dialog itself, Safari and Firefox print layout, phones (iOS "Save to Files" from the share sheet). Chromium's `page.pdf()` is what the tests check.

## Related files

- `src/lib/notes/export.ts`: `exportFileName`, `markdownFile`, `downloadTextFile`, `printPathFor` (pure except the download).
- `src/components/notes/note-editor.tsx` (`exportNote`, the two menu items, `EXPORT_NOTE_EVENT` listener), `src/components/command/command-menu.tsx`, `src/lib/shortcuts.ts` (`EXPORT_NOTE_EVENT`).
- `src/app/print/layout.tsx` (a minimal workspace context for the editor, no shell), `src/app/print/notes/[id]/page.tsx`, `src/components/notes/print-note.tsx`, `src/proxy.ts`.
- Tests: `tests/unit/note-export.test.ts` (8), `e2e/note-export.spec.ts` (3: the Markdown file, the print page with its structure and a real PDF, access).

## Hand-off notes

- **Copy as Markdown and Download as Markdown must stay the same text**: both go through `copyFlavours` (`src/components/editor/copy-note.ts`). Fix a Markdown problem in `src/lib/editor/clipboard/serialize-markdown.ts`, not in the export.
- **The print page removes the `dark` class from `<html>` for that tab** so paper is light; the stored theme is untouched.
- **Toggles:** the page passes no owner id, so every toggle takes its default (open) whatever this device last chose, and a print rule shows hidden toggle content as well.
- **A new block type** that draws itself with a node view needs a look in print (break rules, colours) as well as on screen: add its selector to the `@media print` block if it should stay whole.
- Related: `clipboard-fidelity_v2.md` (the serialiser), `notes-projects-tags_v1.md`, `realtime-collaboration_v3.md`, `permissions-and-sharing_v3.md`.
