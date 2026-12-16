import type { Editor } from "@tiptap/core";
import type { BlockCommentInfo, BlockCommentsOptions } from "./block-comments";

/** Asks the host to start a comment about a block. Does nothing in an editor that has no comments (a task description). */
export function startBlockComment(editor: Editor, info: BlockCommentInfo | null) {
  const extension = editor.extensionManager.extensions.find((e) => e.name === "blockComments");
  (extension?.options as BlockCommentsOptions | undefined)?.onStart(info);
}

/** Whether this editor can host comments, so a menu can leave the item out where there is none. */
export function hasBlockComments(editor: Editor): boolean {
  return editor.extensionManager.extensions.some((e) => e.name === "blockComments");
}
