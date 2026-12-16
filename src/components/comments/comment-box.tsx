"use client";

import { useEffect, useRef, useState } from "react";
import { listMentionable } from "@/actions/comments";
import { Button } from "@/components/ui/button";
import type { MentionableDTO } from "@/lib/comments/dto";
import { COMMENT_MAX, mentionToken } from "@/lib/comments/rules";
import { cn } from "@/lib/utils";

type Mention = { id: string; name: string };

/** The text as typed (`@Name`) back into stored form (`@[id]`), longest names first so "Ann Lee" wins over "Ann". */
export function toStoredBody(text: string, mentions: Mention[]): string {
  let out = text;
  for (const m of [...mentions].sort((a, b) => b.name.length - a.name.length)) {
    out = out.split(`@${m.name}`).join(mentionToken(m.id));
  }
  return out;
}

/** A stored body as the person edits it: tokens shown as `@Name`. */
export function toEditableBody(
  body: string,
  names: Record<string, string>,
): { text: string; mentions: Mention[] } {
  const mentions: Mention[] = [];
  const text = body.replace(/@\[([0-9a-f-]{36})\]/gi, (_, id: string) => {
    const key = id.toLowerCase();
    const name = names[key] ?? "someone";
    if (names[key]) mentions.push({ id: key, name });
    return `@${name}`;
  });
  return { text, mentions };
}

type Props = {
  targetType: "NOTE" | "TASK";
  targetId: string;
  label: string;
  placeholder: string;
  submitLabel: string;
  initial?: { text: string; mentions: Mention[] };
  /** Resolves to an error message, or null when it worked (the box then clears). */
  onSubmit: (body: string) => Promise<string | null>;
  onCancel?: () => void;
  autoFocus?: boolean;
};

/**
 * The plain comment box (V3 feature 06 §6): a textarea, `@` to mention someone who has access to the item,
 * `Ctrl/Cmd+Enter` to send. No formatting, no attachments.
 */
export function CommentBox({
  targetType,
  targetId,
  label,
  placeholder,
  submitLabel,
  initial,
  onSubmit,
  onCancel,
  autoFocus,
}: Props) {
  const [text, setText] = useState(initial?.text ?? "");
  const [mentions, setMentions] = useState<Mention[]>(initial?.mentions ?? []);
  const [query, setQuery] = useState<string | null>(null);
  const [options, setOptions] = useState<MentionableDTO[]>([]);
  const [active, setActive] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  // People who can be mentioned, for the word after the last `@` the cursor is in.
  useEffect(() => {
    if (query === null) return;
    let cancelled = false;
    void listMentionable({ targetType, targetId, query }).then((result) => {
      if (cancelled) return;
      setOptions(result.ok ? result.data : []);
      setActive(0);
    });
    return () => {
      cancelled = true;
    };
  }, [query, targetType, targetId]);

  function onChange(next: string, cursor: number) {
    setText(next);
    const before = next.slice(0, cursor);
    const at = before.lastIndexOf("@");
    const word = at >= 0 ? before.slice(at + 1) : "";
    // A mention being typed: `@` at the start of a word, no line break, short.
    if (
      at >= 0 &&
      (at === 0 || /\s/.test(before[at - 1]!)) &&
      !/[\n]/.test(word) &&
      word.length <= 40
    )
      setQuery(word);
    else {
      setQuery(null);
      setOptions([]);
    }
  }

  function choose(person: MentionableDTO) {
    const cursor = ref.current?.selectionStart ?? text.length;
    const before = text.slice(0, cursor);
    const at = before.lastIndexOf("@");
    const next = `${text.slice(0, at)}@${person.name} ${text.slice(cursor)}`;
    setText(next);
    setMentions((list) => (list.some((m) => m.id === person.id) ? list : [...list, person]));
    setQuery(null);
    setOptions([]);
    requestAnimationFrame(() => {
      const pos = at + person.name.length + 2;
      ref.current?.setSelectionRange(pos, pos);
      ref.current?.focus();
    });
  }

  async function send() {
    const body = toStoredBody(text.trim(), mentions);
    if (!body || pending) return;
    setPending(true);
    setError(null);
    const message = await onSubmit(body);
    setPending(false);
    if (message) {
      setError(message);
      return;
    }
    setText("");
    setMentions([]);
  }

  const listId = `mention-list-${targetId}`;
  const open = query !== null && options.length > 0;

  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <textarea
          ref={ref}
          rows={2}
          value={text}
          autoFocus={autoFocus}
          maxLength={COMMENT_MAX}
          aria-label={label}
          placeholder={placeholder}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open ? `${listId}-${active}` : undefined}
          onChange={(e) => onChange(e.target.value, e.target.selectionStart)}
          onKeyDown={(e) => {
            if (open) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((i) => (i + 1) % options.length);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((i) => (i - 1 + options.length) % options.length);
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                choose(options[active]!);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setQuery(null);
                return;
              }
            }
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void send();
            }
            if (e.key === "Escape" && onCancel) onCancel();
          }}
          className="field-sizing-content min-h-16 w-full resize-none rounded-md border border-input bg-background px-3 py-2 text-[16px] outline-none placeholder:text-muted-foreground focus-visible:border-primary md:text-[14px]"
        />
        {open ? (
          <ul
            id={listId}
            role="listbox"
            aria-label="People you can mention"
            className="absolute right-0 left-0 z-20 mt-1 max-h-48 overflow-y-auto rounded-md border border-border bg-overlay p-1 shadow-md"
          >
            {options.map((person, index) => (
              <li
                key={person.id}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(person);
                }}
                className={cn(
                  "flex h-9 cursor-pointer items-center rounded px-2 type-body-md",
                  index === active && "bg-accent",
                )}
              >
                {person.name}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="type-body-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <Button onClick={() => void send()} disabled={pending || text.trim() === ""}>
          {submitLabel}
        </Button>
        {onCancel ? (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        <span className="ml-auto type-body-sm text-muted-foreground">Ctrl+Enter to send</span>
      </div>
    </div>
  );
}
