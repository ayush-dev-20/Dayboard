import { Extension, type Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { clipQuote } from "@/lib/comments/rules";
import { BLOCK_ID_ATTRIBUTE, BLOCK_ID_TYPES, isBlockId } from "@/lib/editor/block-ids";

// Comments on a block (V3 feature 06 §5): the count marker in the right margin, and the ways to start a thread about a block
// or a selection. The editor only knows block ids and counts; the host (the note page) owns the threads.

export type BlockCommentInfo = { blockId: string; quote: string };

export type BlockCommentsOptions = {
  /** Open threads per block id, read whenever the markers are drawn. */
  getCounts: () => Record<string, number>;
  /** A marker was chosen: show that block's threads. */
  onOpen: (blockId: string) => void;
  /** Start a thread about this block or selection. `null` when it has no id yet (an old note nobody has opened to edit). */
  onStart: (info: BlockCommentInfo | null) => void;
};

const key = new PluginKey("blockComments");
const REFRESH = "blockComments:refresh";

const MARKER_TYPES = new Set<string>(BLOCK_ID_TYPES.filter((t) => t !== "table"));

const idOf = (node: PMNode): string | null => {
  const id = node.attrs?.[BLOCK_ID_ATTRIBUTE];
  return isBlockId(id) ? id : null;
};

/**
 * The block a position is in: the deepest ancestor with an id (a paragraph inside a list item is the block), else the
 * first block with an id inside the node at that position (a handle on a whole list).
 */
export function blockAt(doc: PMNode, pos: number): BlockCommentInfo | null {
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth);
    const id = idOf(node);
    if (id && BLOCK_ID_TYPES.includes(node.type.name as (typeof BLOCK_ID_TYPES)[number]))
      return { blockId: id, quote: clipQuote(node.textContent) };
  }
  const after = doc.nodeAt(pos);
  let found: BlockCommentInfo | null = null;
  after?.descendants((node) => {
    if (found) return false;
    const id = idOf(node);
    if (id) found = { blockId: id, quote: clipQuote(node.textContent) };
    return !found;
  });
  const own = after ? idOf(after) : null;
  return own && after ? { blockId: own, quote: clipQuote(after.textContent) } : found;
}

/** The block the selection is in, with the selected words as the quote when there are any. */
export function blockOfSelection(editor: Editor): BlockCommentInfo | null {
  const { from, to, empty } = editor.state.selection;
  const block = blockAt(editor.state.doc, from);
  if (!block) return null;
  if (empty) return block;
  const words = editor.state.doc.textBetween(from, to, " ").trim();
  return { blockId: block.blockId, quote: words ? clipQuote(words) : block.quote };
}

/** Every block id in the text, for telling a thread whose block was removed. */
export function blockIdsIn(doc: PMNode): Set<string> {
  const ids = new Set<string>();
  doc.descendants((node) => {
    const id = idOf(node);
    if (id) ids.add(id);
  });
  return ids;
}

export const BlockComments = Extension.create<BlockCommentsOptions>({
  name: "blockComments",

  addOptions() {
    return { getCounts: () => ({}), onOpen: () => {}, onStart: () => {} };
  },

  addKeyboardShortcuts() {
    return {
      "Mod-Alt-m": () => {
        this.options.onStart(blockOfSelection(this.editor));
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    return [
      new Plugin({
        key,
        props: {
          decorations: (state) => {
            const counts = options.getCounts();
            const widgets: Decoration[] = [];
            state.doc.descendants((node, pos) => {
              const id = idOf(node);
              const count = id ? (counts[id] ?? 0) : 0;
              if (!id || count === 0 || !MARKER_TYPES.has(node.type.name)) return;
              widgets.push(
                Decoration.widget(
                  pos + 1,
                  () => {
                    const button = document.createElement("button");
                    button.type = "button";
                    button.className = "block-comment-marker";
                    button.contentEditable = "false";
                    button.textContent = String(count);
                    button.setAttribute(
                      "aria-label",
                      count === 1 ? "1 comment" : `${count} comments`,
                    );
                    button.addEventListener("mousedown", (e) => e.preventDefault());
                    button.addEventListener("click", () => options.onOpen(id));
                    return button;
                  },
                  { side: -1, key: `comment-${id}-${count}`, ignoreSelection: true },
                ),
              );
            });
            return DecorationSet.create(state.doc, widgets);
          },
        },
      }),
    ];
  },
});

/** Redraws the markers after the host's counts changed. */
export function refreshBlockComments(editor: Editor) {
  editor.view.dispatch(editor.state.tr.setMeta(REFRESH, true).setMeta("addToHistory", false));
}
