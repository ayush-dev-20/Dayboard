"use client";

import { usePageCommands } from "@/components/command/page-commands";
import { useEffect, useRef, useState } from "react";
import { Ellipsis, MessageSquare } from "lucide-react";
import { toast } from "sonner";
import {
  createTaskFromThread,
  createThread,
  deleteComment,
  editComment,
  reopenThread,
  replyToThread,
  resolveThread,
} from "@/actions/comments";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { CommentDTO, ThreadDTO } from "@/lib/comments/dto";
import { renderMentions } from "@/lib/comments/rules";
import { cn } from "@/lib/utils";
import { CommentBox, toEditableBody } from "./comment-box";
import { useThreads, type ThreadsController } from "./use-threads";

/** "just now", "5 minutes ago", "yesterday", then a date: a short sentence a screen reader can read. */
export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.round((now - new Date(iso).getTime()) / 1000);
  if (seconds < 45) return "just now";
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  if (seconds < 3600) return rtf.format(-Math.round(seconds / 60), "minute");
  if (seconds < 86_400) return rtf.format(-Math.round(seconds / 3600), "hour");
  if (seconds < 7 * 86_400) return rtf.format(-Math.round(seconds / 86_400), "day");
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

type Props = {
  targetType: "NOTE" | "TASK";
  targetId: string;
  className?: string;
  heading?: string;
  /** The threads, when the parent already loads them (a note: the margin markers need them too). */
  controller?: ThreadsController;
  /** A block (or selection) a new thread is about: the box then starts an anchored thread, with the quote shown. */
  anchor?: { blockId: string; quote: string } | null;
  onAnchorDone?: () => void;
  /** Runs before a thread is created: a note saves its text first, so the block id the thread points at exists. */
  beforeCreate?: () => Promise<void>;
  /** The block ids in the text now: a thread about one that is gone reads as detached. Null when not known. */
  presentBlockIds?: Set<string> | null;
  /** Called when a thread about a block is chosen, to scroll to it. */
  onJump?: (blockId: string) => void;
  /** A comment to bring into view (a link or a notification): its thread is shown, scrolled to and outlined for 2 seconds. */
  focusCommentId?: string | null;
};

/**
 * The threads on one task or note (V3 feature 06 §6): open ones, resolved ones folded under them, a box to start a thread
 * and one to reply. Everything is checked on the server; a person who may only read sees no boxes. It refreshes on focus and
 * every 30 seconds while the tab is visible.
 */
export function CommentsSection({
  targetType,
  targetId,
  className,
  heading = "Comments",
  controller,
  anchor,
  onAnchorDone,
  beforeCreate,
  presentBlockIds,
  onJump,
  focusCommentId,
}: Props) {
  // A parent that also needs the threads (a note's margin markers) passes its own controller.
  const own = useThreads(targetType, targetId, !controller);
  const { data, error, announcement, replaceThread } = controller ?? own;
  const [showResolved, setShowResolved] = useState(false);
  // "Comments" from the command menu (V3 feature 11): bring this section into view and start in its box. A note's side
  // panel passes a controller and registers its own handler, so only a standalone section (a task's) does it here.
  const sectionId = `comments-${targetType}-${targetId}`;
  usePageCommands({
    comments: controller
      ? undefined
      : () => {
          const section = document.getElementById(sectionId);
          section?.scrollIntoView({ block: "center" });
          section?.querySelector<HTMLElement>("textarea, [contenteditable='true']")?.focus();
        },
  });
  const focused = useRef<string | null>(null);

  // A comment named by a link: show its thread (opening Resolved if it is there), scroll to it and outline it briefly.
  useEffect(() => {
    if (!focusCommentId || !data || focused.current === focusCommentId) return;
    const thread = data.threads.find((t) => t.comments.some((c) => c.id === focusCommentId));
    if (!thread) return;
    focused.current = focusCommentId;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a resolved thread has to be opened to be shown
    if (thread.status === "RESOLVED") setShowResolved(true);
    window.setTimeout(() => {
      const el = document.getElementById(`thread-${thread.id}`);
      el?.scrollIntoView({ block: "center" });
      el?.classList.add("comment-highlight");
      window.setTimeout(() => el?.classList.remove("comment-highlight"), 2000);
    }, 80);
  }, [focusCommentId, data]);

  if (error) {
    return (
      <section aria-label={heading} className={className}>
        <p className="type-body-sm text-muted-foreground">{error}</p>
      </section>
    );
  }
  if (!data) {
    return (
      <section aria-label={heading} aria-busy="true" className={className}>
        <h3 className="type-label-caps text-muted-foreground">{heading}</h3>
      </section>
    );
  }

  const open = data.threads.filter((t) => t.status === "OPEN");
  const resolved = data.threads.filter((t) => t.status === "RESOLVED");

  return (
    <section id={sectionId} aria-label={heading} className={cn("mt-8", className)}>
      <h3 className="mb-3 flex items-center gap-2 type-label-caps text-muted-foreground">
        <MessageSquare className="size-3.5" strokeWidth={1.5} aria-hidden /> {heading}
        {data.threads.length > 0 ? <span className="type-data-sm">{open.length}</span> : null}
      </h3>
      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>

      {open.length === 0 && resolved.length === 0 ? (
        <p className="mb-3 type-body-sm text-muted-foreground">No comments yet.</p>
      ) : null}

      <ul className="flex flex-col gap-4">
        {open.map((thread) => (
          <ThreadView
            key={thread.id}
            thread={thread}
            canComment={data.canComment}
            canCreateTask={data.role === "OWNER" || data.role === "EDITOR"}
            onChange={(next) => replaceThread(next, thread.id)}
            detached={isDetached(thread, presentBlockIds)}
            onJump={onJump}
          />
        ))}
      </ul>

      {resolved.length > 0 ? (
        <div className="mt-4">
          <button
            type="button"
            aria-expanded={showResolved}
            onClick={() => setShowResolved((v) => !v)}
            className="type-body-sm text-muted-foreground hover:text-foreground"
          >
            {showResolved ? "Hide" : "Show"} resolved ({resolved.length})
          </button>
          {showResolved ? (
            <ul className="mt-3 flex flex-col gap-4">
              {resolved.map((thread) => (
                <ThreadView
                  key={thread.id}
                  thread={thread}
                  canComment={data.canComment}
                  canCreateTask={data.role === "OWNER" || data.role === "EDITOR"}
                  onChange={(next) => replaceThread(next, thread.id)}
                  detached={isDetached(thread, presentBlockIds)}
                  onJump={onJump}
                />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="mt-5">
        {data.canComment ? (
          <>
            {anchor ? (
              <div className="mb-2 flex items-start gap-2">
                <blockquote className="min-w-0 flex-1 border-l-2 border-primary pl-3 type-body-sm text-muted-foreground">
                  {anchor.quote || "This block"}
                </blockquote>
                <Button variant="ghost" onClick={onAnchorDone}>
                  Whole note
                </Button>
              </div>
            ) : null}
            <CommentBox
              key={anchor?.blockId ?? "whole"}
              targetType={targetType}
              targetId={targetId}
              label={anchor ? "Comment on the selected text" : "New comment"}
              placeholder={anchor ? "Comment on this text" : "Add a comment"}
              submitLabel="Comment"
              autoFocus={Boolean(anchor)}
              onSubmit={async (body) => {
                if (anchor) await beforeCreate?.();
                const result = await createThread({
                  targetType,
                  targetId,
                  body,
                  ...(anchor ? { anchorBlockId: anchor.blockId, anchorQuote: anchor.quote } : {}),
                });
                if (!result.ok) return result.error.fieldErrors?.body ?? result.error.message;
                replaceThread(result.data, result.data.id);
                if (anchor) onAnchorDone?.();
                return null;
              }}
            />
          </>
        ) : (
          <p className="type-body-sm text-muted-foreground">You can view comments, not add them.</p>
        )}
      </div>
    </section>
  );
}

const isDetached = (thread: ThreadDTO, present: Set<string> | null | undefined) =>
  Boolean(thread.anchorBlockId && present && !present.has(thread.anchorBlockId));

function ThreadView({
  thread,
  canComment,
  canCreateTask,
  onChange,
  detached,
  onJump,
}: {
  thread: ThreadDTO;
  canComment: boolean;
  /** Making a task needs `create` on the item's project: owners and editors. */
  canCreateTask: boolean;
  onChange: (next: ThreadDTO | null) => void;
  /** The block this thread was about is no longer in the text. */
  detached: boolean;
  onJump?: (blockId: string) => void;
}) {
  const [replying, setReplying] = useState(false);

  async function makeTask() {
    const result = await createTaskFromThread({ threadId: thread.id });
    if (!result.ok) return void toast.error(result.error.message);
    onChange(result.data);
    toast("Task created.");
  }

  async function toggle() {
    const result =
      thread.status === "OPEN"
        ? await resolveThread({ id: thread.id })
        : await reopenThread({ id: thread.id });
    if (!result.ok) return void toast.error(result.error.message);
    onChange(result.data);
  }

  return (
    <li
      id={`thread-${thread.id}`}
      className={cn(
        "rounded-lg border border-border p-3",
        thread.status === "RESOLVED" && "bg-secondary/40",
      )}
    >
      {thread.anchorQuote || thread.anchorBlockId ? (
        <div className="mb-2">
          {thread.anchorBlockId && !detached && onJump ? (
            <button
              type="button"
              onClick={() => onJump(thread.anchorBlockId!)}
              className="block w-full border-l-2 border-border pl-3 text-left type-body-sm text-muted-foreground hover:text-foreground"
            >
              {thread.anchorQuote || "Go to the text"}
            </button>
          ) : (
            <blockquote className="border-l-2 border-border pl-3 type-body-sm text-muted-foreground">
              {thread.anchorQuote}
            </blockquote>
          )}
          {detached ? (
            <p className="mt-1 type-body-sm text-muted-foreground">
              The text this was about was removed.
            </p>
          ) : null}
        </div>
      ) : null}
      <ul className="flex flex-col gap-3">
        {thread.comments.map((comment) => (
          <CommentView
            key={comment.id}
            comment={comment}
            names={thread.names}
            target={{ type: thread.targetType, id: thread.targetId }}
            onChange={(next) => onChange(next)}
          />
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {thread.status === "RESOLVED" ? (
          <span className="type-body-sm text-muted-foreground">
            Resolved{thread.resolvedBy ? ` by ${thread.resolvedBy}` : ""}
          </span>
        ) : null}
        {canComment ? (
          <>
            {thread.status === "OPEN" ? (
              <Button variant="ghost" onClick={() => setReplying((v) => !v)}>
                Reply
              </Button>
            ) : null}
            <Button variant="ghost" onClick={() => void toggle()}>
              {thread.status === "OPEN" ? "Resolve" : "Reopen"}
            </Button>
            {!canCreateTask || thread.comments.some((c) => c.system) ? null : (
              <Button variant="ghost" onClick={() => void makeTask()}>
                Create task
              </Button>
            )}
          </>
        ) : null}
      </div>
      {replying ? (
        <div className="mt-2">
          <CommentBox
            targetType={thread.targetType}
            targetId={thread.targetId}
            label="Reply"
            placeholder="Reply"
            submitLabel="Reply"
            autoFocus
            onCancel={() => setReplying(false)}
            onSubmit={async (body) => {
              const result = await replyToThread({ threadId: thread.id, body });
              if (!result.ok) return result.error.fieldErrors?.body ?? result.error.message;
              onChange(result.data);
              setReplying(false);
              return null;
            }}
          />
        </div>
      ) : null}
    </li>
  );
}

function CommentView({
  comment,
  names,
  target,
  onChange,
}: {
  comment: CommentDTO;
  names: Record<string, string>;
  target: { type: "NOTE" | "TASK"; id: string };
  onChange: (next: ThreadDTO | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const authorName = comment.author?.name ?? "Former member";

  if (comment.system) {
    return (
      <li className="type-body-sm text-muted-foreground">
        Task created ·{" "}
        <a href={`/tasks/${comment.system.taskId}`} className="underline hover:text-foreground">
          Open task
        </a>
      </li>
    );
  }

  if (comment.deleted) {
    return <li className="type-body-sm text-muted-foreground italic">Comment deleted</li>;
  }

  if (editing) {
    return (
      <li>
        <CommentBox
          targetType={target.type}
          targetId={target.id}
          label="Edit comment"
          placeholder=""
          submitLabel="Save"
          autoFocus
          initial={toEditableBody(comment.body, names)}
          onCancel={() => setEditing(false)}
          onSubmit={async (body) => {
            const result = await editComment({ id: comment.id, body });
            if (!result.ok) return result.error.fieldErrors?.body ?? result.error.message;
            onChange(result.data);
            setEditing(false);
            return null;
          }}
        />
      </li>
    );
  }

  return (
    <li>
      <div className="flex items-baseline gap-2">
        <span className="type-label-md text-foreground">{authorName}</span>
        <span className="type-body-sm text-muted-foreground">
          {timeAgo(comment.createdAt)}
          {comment.editedAt ? " · edited" : ""}
        </span>
        {comment.canEdit || comment.canDelete ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`More actions for the comment by ${authorName}`}
              className="ml-auto inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Ellipsis className="size-4" strokeWidth={1.5} aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {comment.canEdit ? (
                <DropdownMenuItem onSelect={() => setEditing(true)}>Edit</DropdownMenuItem>
              ) : null}
              {comment.canDelete ? (
                <DropdownMenuItem
                  className="text-destructive data-[highlighted]:text-destructive"
                  onSelect={async () => {
                    const result = await deleteComment({ id: comment.id });
                    if (!result.ok) return void toast.error(result.error.message);
                    onChange(result.data);
                  }}
                >
                  Delete
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      <p className="mt-0.5 type-body-md break-words whitespace-pre-wrap">
        {renderMentions(comment.body, names)}
      </p>
    </li>
  );
}
