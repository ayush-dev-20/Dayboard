import { copyFlavours } from "@/components/editor/copy-note";
import type { NoteRefReader } from "@/lib/editor/clipboard/note-refs";
import type { TiptapDoc } from "@/lib/editor/types";

// "Download as Markdown" (V3, notes export): the same text "Copy as Markdown" gives, as a file named after the note.
// Pure: no I/O, so it is unit-tested. The PDF is a print page (`/print/notes/[id]`), not generated here.

const UNSAFE_IN_NAME = /[\\/:*?"<>|\u0000-\u001f\u007f]+/g;
const MAX_NAME = 80;

/** A name every operating system accepts, from the note's title. */
export function exportFileName(title: string, extension: "md" | "pdf" = "md"): string {
  const cleaned = title
    .replace(UNSAFE_IN_NAME, " ")
    .replace(/\s+/g, " ")
    .trim()
    // Windows refuses a trailing dot or space, and every system treats a leading dot as hidden.
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "")
    .slice(0, MAX_NAME)
    .trim();
  return `${cleaned || "Untitled note"}.${extension}`;
}

export type MarkdownFile = { filename: string; content: string; mime: string };

export function markdownFile(
  title: string,
  doc: TiptapDoc,
  noteRefs?: NoteRefReader,
): MarkdownFile {
  const text = copyFlavours(doc, title, noteRefs).text;
  return {
    filename: exportFileName(title, "md"),
    // One newline at the end, as a text editor leaves it.
    content: `${text.replace(/\s+$/, "")}\n`,
    mime: "text/markdown;charset=utf-8",
  };
}

/** Starts a browser download of text. Returns false where the browser cannot (no DOM). */
export function downloadTextFile(file: MarkdownFile): boolean {
  if (typeof document === "undefined") return false;
  const url = URL.createObjectURL(new Blob([file.content], { type: file.mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = file.filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  // The download has started by the time the task after the click runs.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

/** Where a note's printable page lives. */
export const printPathFor = (noteId: string) => `/print/notes/${noteId}`;
