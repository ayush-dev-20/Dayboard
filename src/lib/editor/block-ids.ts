// Stable ids for blocks, so a comment can point at a paragraph and keep pointing at it as the text changes (V3 feature 06 §2).
// The Unique ID extension assigns them in the editor; `sanitizeDoc` keeps a valid one on the block types below and drops
// anything else. They are never part of the text copy, of copied text or of search.

export const BLOCK_ID_ATTRIBUTE = "blockId";

/** The blocks a comment can be about. Table cells are left out: the table is the block. */
export const BLOCK_ID_TYPES = [
  "paragraph",
  "heading",
  "listItem",
  "taskItem",
  "blockquote",
  "codeBlock",
  "callout",
  "toggle",
  "table",
] as const;

export const BLOCK_ID_PATTERN = /^[A-Za-z0-9_-]{8,36}$/;

export const isBlockId = (value: unknown): value is string =>
  typeof value === "string" && BLOCK_ID_PATTERN.test(value);

type Json = { attrs?: Record<string, unknown>; content?: Json[] } & Record<string, unknown>;

/**
 * The document without the empty `blockId: null` attributes the editor reports on blocks that have no id yet, and with an
 * `attrs` object left out when that was all it held. Tests compare documents with it; a saved document goes through
 * `sanitizeDoc`, which drops them anyway.
 */
export function withoutEmptyBlockIds<T>(doc: T): T {
  const walk = (node: Json): Json => {
    const out: Json = { ...node };
    if (out.attrs && out.attrs[BLOCK_ID_ATTRIBUTE] === null) {
      const { [BLOCK_ID_ATTRIBUTE]: _drop, ...rest } = out.attrs;
      void _drop;
      if (Object.keys(rest).length > 0) out.attrs = rest;
      else delete out.attrs;
    }
    if (out.content) out.content = out.content.map(walk);
    return out;
  };
  return walk(doc as unknown as Json) as unknown as T;
}

/** The block ids in a saved-form document (JSON), in order, for telling a thread whose block was removed. */
export function blockIdsInJson(doc: unknown): string[] {
  const ids: string[] = [];
  const walk = (node: unknown) => {
    if (typeof node !== "object" || node === null) return;
    const n = node as { attrs?: Record<string, unknown>; content?: unknown[] };
    const id = n.attrs?.[BLOCK_ID_ATTRIBUTE];
    if (isBlockId(id)) ids.push(id);
    n.content?.forEach(walk);
  };
  walk(doc);
  return ids;
}

/**
 * A comparison key for a document that ignores block ids (and the empty `attrs` they leave): two documents with the same
 * key differ only in which blocks are numbered. The editor uses it so that numbering blocks is not an edit.
 */
export function keyWithoutBlockIds(doc: unknown): string {
  const strip = (node: unknown): unknown => {
    if (typeof node !== "object" || node === null) return node;
    const n = { ...(node as Record<string, unknown>) };
    if (n.attrs && typeof n.attrs === "object") {
      const { [BLOCK_ID_ATTRIBUTE]: _id, ...rest } = n.attrs as Record<string, unknown>;
      void _id;
      if (Object.keys(rest).length > 0) n.attrs = rest;
      else delete n.attrs;
    }
    if (Array.isArray(n.content)) n.content = n.content.map(strip);
    return n;
  };
  return JSON.stringify(strip(doc));
}
