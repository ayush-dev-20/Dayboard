import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

vi.mock("@/actions/notes", () => ({}));

import { readLive, seedYDoc } from "@/lib/collab/convert";
import {
  clipQuote,
  mentionToken,
  parseMentions,
  renderMentions,
  taskTitleFromComment,
} from "@/lib/comments/rules";
import {
  blockIdsInJson,
  isBlockId,
  keyWithoutBlockIds,
  withoutEmptyBlockIds,
} from "@/lib/editor/block-ids";
import { sanitizeDoc } from "@/lib/editor/schema";
import type { TiptapDoc } from "@/lib/editor/types";

const ID = "b3f1c0aa-1111-4222-8333-444455556666";
const p = (text: string, blockId?: unknown) => ({
  type: "paragraph",
  ...(blockId !== undefined ? { attrs: { blockId } } : {}),
  content: [{ type: "text", text }],
});
const doc = (...content: unknown[]) => ({ type: "doc", content }) as TiptapDoc;

describe("block ids in the document", () => {
  it("accept only the editor's shape", () => {
    expect(isBlockId(ID)).toBe(true);
    expect(isBlockId("short")).toBe(false);
    expect(isBlockId("has space in it")).toBe(false);
    expect(isBlockId("a".repeat(37))).toBe(false);
    expect(isBlockId(42)).toBe(false);
  });

  it("sanitizeDoc keeps a valid id on a block and drops a bad one", () => {
    expect(sanitizeDoc(doc(p("a", ID))).content?.[0]?.attrs).toEqual({ blockId: ID });
    expect(sanitizeDoc(doc(p("a", "bad id!"))).content?.[0]?.attrs).toBeUndefined();
    expect(sanitizeDoc(doc(p("a", null))).content?.[0]?.attrs).toBeUndefined();
    expect(sanitizeDoc(doc(p("a", { evil: 1 }))).content?.[0]?.attrs).toBeUndefined();
  });

  it("keeps the other attributes beside the id (a heading's level)", () => {
    const out = sanitizeDoc(
      doc({
        type: "heading",
        attrs: { level: 2, blockId: ID },
        content: [{ type: "text", text: "T" }],
      }),
    );
    expect(out.content?.[0]?.attrs).toEqual({ level: 2, blockId: ID });
  });

  it("does not keep an id on a block that cannot be commented (a table cell)", () => {
    const table = {
      type: "table",
      attrs: { blockId: ID },
      content: [
        {
          type: "tableRow",
          content: [{ type: "tableCell", attrs: { blockId: "cell-id-12345" }, content: [p("c")] }],
        },
      ],
    };
    const out = sanitizeDoc(doc(table));
    expect(out.content?.[0]?.attrs).toEqual({ blockId: ID });
    expect(JSON.stringify(out.content?.[0]?.content)).not.toContain("cell-id-12345");
  });

  it("the text copy and the comparison key ignore ids", () => {
    const withIds = doc(p("same", ID));
    const without = doc(p("same"));
    expect(keyWithoutBlockIds(withIds)).toBe(keyWithoutBlockIds(without));
    expect(keyWithoutBlockIds(doc(p("same", null)))).toBe(keyWithoutBlockIds(without));
    expect(keyWithoutBlockIds(doc(p("other", ID)))).not.toBe(keyWithoutBlockIds(without));
    expect(blockIdsInJson(withIds)).toEqual([ID]);
    expect(withoutEmptyBlockIds(doc(p("x", null)))).toEqual(doc(p("x")));
  });

  it("survive the shared document (live editing) unchanged", () => {
    const original = sanitizeDoc(doc(p("a", ID), p("b")));
    const ydoc = seedYDoc({ contentJson: original, title: "", emoji: null });
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(ydoc));
    expect(readLive(copy).doc).toEqual(original);
  });
});

describe("comment rules", () => {
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";

  it("find the people a comment mentions, once each", () => {
    expect(
      parseMentions(`Hi ${mentionToken(A)} and ${mentionToken(B)} and again ${mentionToken(A)}`),
    ).toEqual([A, B]);
    expect(parseMentions("no mentions @ here @[not-an-id]")).toEqual([]);
  });

  it("show names for mentions, and 'someone' for an unknown one", () => {
    expect(renderMentions(`Thanks ${mentionToken(A)}`, { [A]: "Ana" })).toBe("Thanks @Ana");
    expect(renderMentions(`Thanks ${mentionToken(B)}`, { [A]: "Ana" })).toBe("Thanks @someone");
  });

  it("clip a quote to 200 characters on one line", () => {
    expect(clipQuote("  one\n two   three ")).toBe("one two three");
    expect(clipQuote("x".repeat(300))).toHaveLength(200);
  });

  it("title a task from the first 80 characters of a comment", () => {
    expect(taskTitleFromComment(`Please ${mentionToken(A)} fix this`, { [A]: "Ana" })).toBe(
      "Please @Ana fix this",
    );
    expect(taskTitleFromComment("y".repeat(200), {})).toHaveLength(80);
    expect(taskTitleFromComment("   ", {})).toBe("Follow up");
  });
});
