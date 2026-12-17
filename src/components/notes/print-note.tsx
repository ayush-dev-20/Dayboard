"use client";

import { useEffect, useRef } from "react";
import { Printer } from "lucide-react";
import { RichTextEditor } from "@/components/editor/rich-text-editor";
import { Button } from "@/components/ui/button";
import type { TiptapDoc } from "@/lib/editor/types";

// The note, drawn by the same editor that writes it (read only), so headings, lists, tables, callouts, code and images
// look as they do on screen and keep their structure in the PDF. Opens the print dialog once the page is ready.

type Props = {
  id: string;
  title: string;
  emoji: string | null;
  contentJson: TiptapDoc;
  updatedAt: string;
};

const READY_TIMEOUT_MS = 8000;

/** The editor is built after the page loads: wait for it, then for its images and the fonts. */
async function pageReady(): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (!document.querySelector(".print-sheet .ProseMirror") && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await document.fonts?.ready;
  const pending = Array.from(document.images).filter((img) => !img.complete);
  await Promise.race([
    Promise.all(
      pending.map(
        (img) =>
          new Promise<void>((resolve) => {
            img.addEventListener("load", () => resolve(), { once: true });
            img.addEventListener("error", () => resolve(), { once: true });
          }),
      ),
    ),
    new Promise((resolve) => setTimeout(resolve, Math.max(0, deadline - Date.now()))),
  ]);
}

export function PrintNote({ id, title, emoji, contentJson, updatedAt }: Props) {
  const started = useRef(false);

  useEffect(() => {
    // Paper is light whatever the person's theme is. This tab only: the stored choice is not touched.
    document.documentElement.classList.remove("dark");
    document.documentElement.style.colorScheme = "light";
    if (started.current) return;
    started.current = true;
    void pageReady().then(() => window.print());
  }, []);

  const name = title.trim() || "Untitled note";
  return (
    <div className="print-sheet" data-note-id={id}>
      <div className="print-toolbar">
        <p className="type-body-md text-muted-foreground">
          Choose <strong>Save as PDF</strong> as the destination in the print window.
        </p>
        <Button type="button" onClick={() => window.print()}>
          <Printer strokeWidth={1.5} aria-hidden /> Print or save as PDF
        </Button>
      </div>
      <article className="print-article">
        <h1 className="print-title">
          {emoji ? <span aria-hidden>{emoji} </span> : null}
          {name}
        </h1>
        <p className="print-meta">
          Updated{" "}
          <time dateTime={updatedAt}>
            {new Date(updatedAt).toLocaleDateString(undefined, {
              year: "numeric",
              month: "long",
              day: "numeric",
            })}
          </time>
        </p>
        <RichTextEditor
          readOnly
          variant="document"
          label={`${name}, printable view`}
          initialContent={contentJson}
          onChange={() => {}}
        />
      </article>
    </div>
  );
}
