// Comment rules that need no database (V3 feature 06 §2, §3, §7).

export const COMMENT_MAX = 2000;
export const QUOTE_MAX = 200;
export const COMMENTS_PER_MINUTE = 30;
export const COMMENTS_PER_ITEM = 1000;
/** At most one mention email per person in this window (further mentions only reach the list). */
export const MENTION_EMAIL_WINDOW_MS = 10 * 60 * 1000;

const MENTION = /@\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]/gi;

/** The people a comment mentions, from its `@[id]` tokens: lower-cased, each once, in order of appearance. */
export function parseMentions(body: string): string[] {
  const seen = new Set<string>();
  for (const match of body.matchAll(MENTION)) seen.add(match[1]!.toLowerCase());
  return [...seen];
}

/** The token for a person, as the comment box inserts it. */
export const mentionToken = (userId: string) => `@[${userId}]`;

/**
 * The body as plain text for a place that cannot show names (a notification line, a log): every mention becomes `@name` when
 * the name is known, else `@someone`.
 */
export function renderMentions(body: string, names: Record<string, string>): string {
  return body.replace(MENTION, (_, id: string) => `@${names[id.toLowerCase()] ?? "someone"}`);
}

/** The words of the block a thread is about, kept short enough to read in the panel. */
export function clipQuote(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= QUOTE_MAX ? flat : `${flat.slice(0, QUOTE_MAX - 1).trimEnd()}…`;
}

/** A task made from a thread: the first words of its first comment, 80 characters at most, mentions shown as names. */
export function taskTitleFromComment(body: string, names: Record<string, string>): string {
  const flat = renderMentions(body, names).replace(/\s+/g, " ").trim();
  if (flat.length === 0) return "Follow up";
  return flat.length <= 80 ? flat : `${flat.slice(0, 79).trimEnd()}…`;
}

export type ThreadCounts = { open: number; resolved: number };
