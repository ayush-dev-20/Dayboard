// What the comment screens receive (V3 feature 06 §6). No notification or comment ever carries a title; the thread's item is
// named by the page that shows it.

export type CommentAuthor = { id: string; name: string } | null;

export type CommentDTO = {
  id: string;
  threadId: string;
  /** Null after the author's account was deleted: shown as "Former member". */
  author: CommentAuthor;
  /** Plain text with `@[user-id]` tokens; `names` turns them into text. */
  body: string;
  /** A comment that was deleted but has replies under it: shown as "Comment deleted", with no text. */
  deleted: boolean;
  /** A system reply such as "Task created", with the id of the task. */
  system: { kind: "TASK_CREATED"; taskId: string } | null;
  createdAt: string;
  editedAt: string | null;
  canEdit: boolean;
  canDelete: boolean;
};

export type ThreadDTO = {
  id: string;
  targetType: "NOTE" | "TASK";
  targetId: string;
  anchorBlockId: string | null;
  anchorQuote: string | null;
  status: "OPEN" | "RESOLVED";
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
  lastCommentAt: string;
  comments: CommentDTO[];
  /** Names for the `@[id]` tokens in this thread's comments. */
  names: Record<string, string>;
};

export type ThreadsDTO = {
  /** The person's role on the item. */
  role: "OWNER" | "EDITOR" | "COMMENTER" | "VIEWER";
  canComment: boolean;
  /** Names for the `@[id]` tokens in the bodies, for people who still exist. */
  names: Record<string, string>;
  threads: ThreadDTO[];
};

export type MentionableDTO = { id: string; name: string };
