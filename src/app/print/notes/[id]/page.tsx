import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { PrintNote } from "@/components/notes/print-note";
import { getNote } from "@/db/queries/notes";
import { requireUser } from "@/lib/session";
import { idSchema } from "@/lib/validations/tasks";
import { readAccessFor } from "@/modules/permissions/acting";

// A note as a page made for paper (V3, notes export). Anyone who can read the note can print it; the same access check as the
// note's own page, so a stranger and a missing id look the same. The browser's "Save as PDF" turns it into a PDF with real,
// selectable text. It only reads: nothing here changes the note.

const load = cache(async (id: string) => {
  const user = await requireUser({ redirect: true });
  if (!idSchema.safeParse(id).success) return null;
  const access = await readAccessFor(user.id, "NOTE", id);
  if (!access) return null;
  return getNote(access.ownerId, id);
});

// The tab's title is the note's, so the PDF is saved under that name.
export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const note = await load((await params).id);
  return { title: note?.title.trim() || "Untitled note", robots: { index: false } };
}

export default async function PrintNotePage({ params }: { params: Promise<{ id: string }> }) {
  const note = await load((await params).id);
  if (!note) notFound();
  return (
    <PrintNote
      id={note.id}
      title={note.title}
      emoji={note.emoji}
      contentJson={note.contentJson}
      updatedAt={note.updatedAt}
    />
  );
}
