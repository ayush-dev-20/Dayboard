// @vitest-environment jsdom
import { Editor } from "@tiptap/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createExtensions } from "@/components/editor/extensions";
import { LIST_MAX_DEPTH } from "@/lib/editor/limits";
import { serializeMarkdown } from "@/lib/editor/clipboard/serialize-markdown";
import { toPlainText } from "@/lib/editor/projection";
import { sanitizeDoc } from "@/lib/editor/schema";
import type { TiptapDoc, TiptapNode } from "@/lib/editor/types";

vi.mock("@/actions/notes", () => ({
  createLinkedNoteForTask: vi.fn(),
  createNote: vi.fn(),
  createSubNote: vi.fn(),
  findNotesForLink: vi.fn(async () => ({ ok: true, data: [] })),
  getNoteMetas: vi.fn(async () => ({ ok: true, data: [] })),
  restoreNote: vi.fn(),
  restoreNoteAsTopLevel: vi.fn(),
}));

// Checklists nest: Tab makes an item a sub-item of the one above, Shift+Tab brings it back (the person's report that
// Tab did nothing on a checkbox). The same document must also pass the server's checks and read well as plain text.

const p = (text: string): TiptapNode => ({ type: "paragraph", content: [{ type: "text", text }] });
const item = (text: string, checked = false, ...sub: TiptapNode[]): TiptapNode => ({
  type: "taskItem",
  attrs: { checked },
  content: [p(text), ...sub],
});
const list = (...items: TiptapNode[]): TiptapNode => ({ type: "taskList", content: items });
const doc = (...content: TiptapNode[]): TiptapDoc => ({ type: "doc", content });

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));

function makeEditor(content: TiptapDoc) {
  const editor = new Editor({
    extensions: createExtensions("", { interactive: true, blockIds: false }),
    content,
  });
  editors.push(editor);
  return editor;
}

/** Puts the cursor at the end of the paragraph that holds this text, then presses a key like a person would. */
function press(editor: Editor, key: string, shiftKey = false) {
  const event = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  return editor.view.someProp("handleKeyDown", (f) => f(editor.view, event)) ?? false;
}
function cursorAfter(editor: Editor, text: string) {
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.isText && node.text === text) at = pos + node.nodeSize;
  });
  expect(at).toBeGreaterThan(0);
  editor.commands.setTextSelection(at);
}
/** The document as nested arrays, without the empty paragraph the editor keeps at the very end. */
const shape = (editor: Editor) => {
  const json = editor.getJSON() as TiptapDoc;
  const last = json.content?.at(-1);
  const body =
    last?.type === "paragraph" && !last.content?.length ? json.content!.slice(0, -1) : json.content;
  return JSON.stringify(
    (function walk(node: TiptapNode): unknown {
      if (node.type === "text") return node.text;
      return node.content ? [node.type, ...node.content.map(walk)] : node.type;
    })({ ...json, content: body }),
  );
};

describe("nested checklists in the editor", () => {
  it("Tab makes the item a sub-item of the one above, and Shift+Tab brings it back", () => {
    const editor = makeEditor(doc(list(item("Plan trip"), item("Book flights"))));
    cursorAfter(editor, "Book flights");

    expect(press(editor, "Tab")).toBe(true);
    expect(shape(editor)).toBe(
      JSON.stringify([
        "doc",
        [
          "taskList",
          [
            "taskItem",
            ["paragraph", "Plan trip"],
            ["taskList", ["taskItem", ["paragraph", "Book flights"]]],
          ],
        ],
      ]),
    );

    expect(press(editor, "Tab", true)).toBe(true);
    expect(shape(editor)).toBe(
      JSON.stringify([
        "doc",
        [
          "taskList",
          ["taskItem", ["paragraph", "Plan trip"]],
          ["taskItem", ["paragraph", "Book flights"]],
        ],
      ]),
    );
  });

  it("the first item has nothing above it to join, so Tab leaves the list alone", () => {
    const editor = makeEditor(doc(list(item("Only"), item("Second"))));
    cursorAfter(editor, "Only");
    const before = shape(editor);
    press(editor, "Tab");
    expect(shape(editor)).toBe(before);
  });

  it("a sub-item keeps its own checked state", () => {
    const editor = makeEditor(doc(list(item("Parent", true), item("Child", false))));
    cursorAfter(editor, "Child");
    press(editor, "Tab");
    const json = editor.getJSON() as TiptapDoc;
    const parent = json.content![0]!.content![0]!;
    expect(parent.attrs?.checked).toBe(true);
    expect(parent.content![1]!.content![0]!.attrs?.checked).toBe(false);
  });
});

describe("nested checklists in a saved note", () => {
  const nested = doc(
    list(item("Plan trip", false, list(item("Book flights", true), item("Pack"))), item("Rest")),
  );

  it("the server accepts them, and the search text keeps every item", () => {
    expect(() => sanitizeDoc(nested)).not.toThrow();
    expect(toPlainText(sanitizeDoc(nested))).toBe(
      "[ ] Plan trip\n[x] Book flights\n[ ] Pack\n[ ] Rest",
    );
  });

  it("copy as Markdown keeps the nesting", () => {
    expect(serializeMarkdown(nested.content!)).toBe(
      "- [ ] Plan trip\n      - [x] Book flights\n      - [ ] Pack\n- [ ] Rest",
    );
  });

  it("counts them in the six-level limit, like bullets and numbers", () => {
    const levels = (n: number): TiptapNode => {
      let inner: TiptapNode = list(item("x"));
      for (let i = 1; i < n; i += 1) inner = list(item("x", false, inner));
      return inner;
    };
    expect(() => sanitizeDoc(doc(levels(LIST_MAX_DEPTH)))).not.toThrow();
    expect(() => sanitizeDoc(doc(levels(LIST_MAX_DEPTH + 1)))).toThrow(/six levels/);
  });
});
