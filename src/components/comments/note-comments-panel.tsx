"use client";

import { MessageSquare, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { DESKTOP_QUERY, useMediaQuery } from "@/hooks/use-media-query";
import { CommentsSection } from "./comments-section";
import type { ThreadsController } from "./use-threads";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  noteId: string;
  controller: ThreadsController;
  anchor: { blockId: string; quote: string } | null;
  onAnchorDone: () => void;
  beforeCreate: () => Promise<void>;
  presentBlockIds: Set<string> | null;
  onJump: (blockId: string) => void;
  /** Starts a thread about the words selected in the text (the way a reader who cannot edit begins one). */
  onStartFromSelection: () => void;
  focusCommentId?: string | null;
};

/**
 * A note's comments (V3 feature 06 §6): a docked panel beside the text on wide screens (the text stays usable, nothing
 * dims), a bottom sheet on a phone. The same section either way.
 */
export function NoteCommentsPanel({ open, onOpenChange, ...rest }: Props) {
  const wide = useMediaQuery(DESKTOP_QUERY);

  const body = (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
      {rest.controller.data?.canComment ? (
        <Button variant="secondary" onClick={rest.onStartFromSelection} className="mb-2 self-start">
          Comment on selected text
        </Button>
      ) : null}
      <CommentsSection
        targetType="NOTE"
        targetId={rest.noteId}
        heading="Comments"
        className="mt-2"
        controller={rest.controller}
        anchor={rest.anchor}
        onAnchorDone={rest.onAnchorDone}
        beforeCreate={rest.beforeCreate}
        presentBlockIds={rest.presentBlockIds}
        onJump={rest.onJump}
        focusCommentId={rest.focusCommentId}
      />
    </div>
  );

  if (!open) return null;

  if (wide) {
    return (
      <aside
        aria-label="Comments"
        className="fixed top-12 right-0 bottom-0 z-30 flex w-[22rem] flex-col border-l border-border bg-overlay shadow-float"
      >
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
          <MessageSquare className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden />
          <h2 className="flex-1 type-label-md">Comments</h2>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            aria-label="Close comments"
            className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
          >
            <X className="size-4" strokeWidth={1.5} aria-hidden />
          </button>
        </div>
        {body}
      </aside>
    );
  }

  return (
    <Sheet open onOpenChange={onOpenChange}>
      <SheetContent side="bottom" aria-describedby={undefined}>
        <SheetTitle className="px-4 pt-4 type-label-md">Comments</SheetTitle>
        <SheetDescription className="sr-only">Comments on this note</SheetDescription>
        {body}
      </SheetContent>
    </Sheet>
  );
}
