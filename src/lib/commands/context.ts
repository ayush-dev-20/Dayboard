import {
  Archive,
  Copy,
  Download,
  FileText,
  File,
  Link2,
  ListChecks,
  MessageSquare,
  Pencil,
  Share2,
  Shapes,
} from "lucide-react";
import type { Command, PageCommandId } from "./types";

// Context commands (V3 feature 11 §2 and §3): what the current page can do. They show only while the page that is open
// offers them (`usePageCommands`), so a viewer's read-only note never lists Share and a page that does not exist never
// lists anything. The command calls the page's handler; the action behind it checks access again on the server.

function onPage(
  id: string,
  title: string,
  page: PageCommandId,
  icon: Command["icon"],
  keywords: readonly string[] = [],
): Command {
  return {
    id,
    title,
    keywords,
    group: "context",
    icon,
    when: (ctx) => ctx.page.has(page),
    run: { type: "page", id: page },
  };
}

export const CONTEXT_COMMANDS: readonly Command[] = [
  onPage("page-share", "Share…", "share", Share2, ["invite", "collaborate", "permissions"]),
  onPage("page-share-project", "Share project…", "share-project", Share2, [
    "invite",
    "collaborate",
  ]),
  onPage("page-copy-link", "Copy link", "copy-link", Link2, ["url"]),
  onPage("page-comments", "Comments", "comments", MessageSquare, ["discuss", "thread"]),
  onPage("page-link-task", "Link a task…", "link-task", ListChecks, ["attach"]),
  onPage("page-link-note", "Link a note…", "link-note", File, ["attach"]),
  onPage("page-link-canvas", "Link a canvas…", "link-canvas", Shapes, ["attach"]),
  onPage("page-archive", "Archive", "archive", Archive, ["unarchive"]),
  onPage("page-copy-note", "Copy note", "copy-note", Copy),
  onPage("page-copy-note-markdown", "Copy as Markdown", "copy-note-markdown", Copy),
  onPage(
    "page-download-note-markdown",
    "Download as Markdown",
    "download-note-markdown",
    Download,
    ["export"],
  ),
  onPage("page-export-note-pdf", "Export as PDF", "export-note-pdf", FileText, [
    "print",
    "download",
  ]),
  onPage("page-draw-with-ai", "Draw with AI…", "draw-with-ai", Pencil, ["diagram"]),
  onPage("page-export-canvas", "Export as PNG", "export-canvas", Download, ["image", "download"]),
  onPage("page-export-canvas-svg", "Export as SVG", "export-canvas-svg", Download, [
    "vector",
    "download",
  ]),
];
