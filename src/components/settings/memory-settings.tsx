"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  addMemoryAction,
  dismissSuggestionAction,
  forgetAllMemoriesAction,
  forgetMemoryAction,
  keepSuggestionAction,
  setMemoryPreferencesAction,
  updateMemoryAction,
} from "@/actions/memory";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { formatAgo } from "@/lib/dates/relative";
import {
  CATEGORY_HINTS,
  CATEGORY_LABELS,
  confidenceWord,
  MEMORY_CATEGORIES,
  MEMORY_FORGET_UNDO_MS,
  MEMORY_LIMIT,
  MEMORY_MAX_CHARS,
  type MemoryCategory,
} from "@/lib/memory/types";
import type { MemoryPrefs, MemoryView, SourceView } from "@/modules/memory/service";
import { cn } from "@/lib/utils";
import { SettingsRow } from "./settings-ui";

// The Memory page (V3 feature 10 §6). A person sees every memory with where it came from and how it was used, and can add, edit,
// switch off or forget it, or turn memory or a category off. Forgetting is real; the 10 second Undo is a delay before the call.

type Props = {
  prefs: MemoryPrefs;
  memories: MemoryView[];
  aiOn: boolean;
  timeZone: string;
  nowMs: number;
  highlightIds: string[];
};

export function MemorySettings({
  prefs: initial,
  memories,
  aiOn,
  timeZone,
  nowMs,
  highlightIds,
}: Props) {
  const router = useRouter();
  const [prefs, setPrefs] = useState(initial);
  const [tab, setTab] = useState<"memories" | "suggestions">("memories");
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [confirmAll, setConfirmAll] = useState(false);
  const [busyAll, setBusyAll] = useState(false);
  const pendingForgets = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [, startTransition] = useTransition();

  const approved = useMemo(
    () => memories.filter((m) => m.state === "APPROVED" && !hidden.has(m.id)),
    [memories, hidden],
  );
  const suggested = useMemo(
    () => memories.filter((m) => m.state === "SUGGESTED" && !hidden.has(m.id)),
    [memories, hidden],
  );

  // Leaving the page within the 10 seconds does not undo anything: the forgets that were waiting are sent now.
  useEffect(() => {
    const pending = pendingForgets.current;
    return () => {
      for (const [id, timer] of pending) {
        clearTimeout(timer);
        void forgetMemoryAction({ id });
      }
      pending.clear();
    };
  }, []);

  async function savePrefs(patch: Parameters<typeof setMemoryPreferencesAction>[0]) {
    const before = prefs;
    const p = patch as {
      memoryEnabled?: boolean;
      suggestionsEnabled?: boolean;
      categories?: Partial<Record<MemoryCategory, boolean>>;
    };
    setPrefs({
      memoryEnabled: p.memoryEnabled ?? prefs.memoryEnabled,
      suggestionsEnabled: p.suggestionsEnabled ?? prefs.suggestionsEnabled,
      categoriesEnabled: { ...prefs.categoriesEnabled, ...(p.categories ?? {}) },
    });
    const result = await setMemoryPreferencesAction(patch);
    if (!result.ok) {
      setPrefs(before);
      toast.error(result.error.message);
    } else {
      router.refresh();
    }
  }

  function forget(m: MemoryView) {
    setHidden((h) => new Set(h).add(m.id));
    const timer = setTimeout(() => {
      pendingForgets.current.delete(m.id);
      void forgetMemoryAction({ id: m.id }).then((r) => {
        if (!r.ok) {
          setHidden((h) => {
            const next = new Set(h);
            next.delete(m.id);
            return next;
          });
          toast.error(r.error.message);
        } else {
          startTransition(() => router.refresh());
        }
      });
    }, MEMORY_FORGET_UNDO_MS);
    pendingForgets.current.set(m.id, timer);
    toast("Forgotten. It can’t be recovered after this.", {
      duration: MEMORY_FORGET_UNDO_MS,
      action: {
        label: "Undo",
        onClick: () => {
          clearTimeout(timer);
          pendingForgets.current.delete(m.id);
          setHidden((h) => {
            const next = new Set(h);
            next.delete(m.id);
            return next;
          });
        },
      },
    });
  }

  async function forgetAll() {
    setBusyAll(true);
    const result = await forgetAllMemoriesAction();
    setBusyAll(false);
    setConfirmAll(false);
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    toast.success(
      `Forgot ${result.data.forgotten} ${result.data.forgotten === 1 ? "memory" : "memories"}.`,
    );
    router.refresh();
  }

  const missing = highlightIds.filter((id) => !memories.some((m) => m.id === id)).length;
  const off = !prefs.memoryEnabled;

  return (
    <>
      <SettingsRow
        title="Remember things for me"
        description="Dayboard only remembers what you save here. You can see, change and delete it at any time."
      >
        <span className="inline-flex items-center gap-2">
          <span className="type-body-sm text-muted-foreground" aria-hidden>
            {prefs.memoryEnabled ? "On" : "Off"}
          </span>
          <Switch
            checked={prefs.memoryEnabled}
            onCheckedChange={(v) => void savePrefs({ memoryEnabled: v })}
            aria-label="Remember things for me"
          />
        </span>
      </SettingsRow>

      {aiOn ? (
        <SettingsRow
          title="Let AI suggest memories from a note"
          description="Only when you choose “Suggest memories” on a note you own. Suggestions are never used until you keep them."
        >
          <span className="inline-flex items-center gap-2">
            <span className="type-body-sm text-muted-foreground" aria-hidden>
              {prefs.suggestionsEnabled ? "On" : "Off"}
            </span>
            <Switch
              checked={prefs.suggestionsEnabled}
              onCheckedChange={(v) => void savePrefs({ suggestionsEnabled: v })}
              aria-label="Let AI suggest memories from a note"
              disabled={off}
            />
          </span>
        </SettingsRow>
      ) : (
        <p role="status" className="mt-3 type-body-sm text-muted-foreground">
          AI is off, so memories are not used in answers and suggestions are unavailable. You can
          still keep and edit them.
        </p>
      )}

      <section className="mt-6" aria-labelledby="memory-categories">
        <h3 id="memory-categories" className="type-label-caps text-muted-foreground">
          Categories
        </h3>
        <p className="mt-1 type-body-sm text-muted-foreground">
          Turning a category off keeps its memories but stops using them.
        </p>
        <ul className="mt-1">
          {MEMORY_CATEGORIES.map((c) => (
            <li
              key={c}
              className="flex min-h-11 items-center justify-between gap-3 border-b border-border py-2"
            >
              <span className="min-w-0">
                <span className="type-body-md font-semibold text-foreground">
                  {CATEGORY_LABELS[c]}
                </span>{" "}
                <span className="type-body-sm text-muted-foreground">{CATEGORY_HINTS[c]}</span>
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="type-body-sm text-muted-foreground" aria-hidden>
                  {prefs.categoriesEnabled[c] ? "On" : "Off"}
                </span>
                <Switch
                  checked={prefs.categoriesEnabled[c]}
                  onCheckedChange={(v) => void savePrefs({ categories: { [c]: v } })}
                  aria-label={`Use ${CATEGORY_LABELS[c]} memories`}
                />
              </span>
            </li>
          ))}
        </ul>
      </section>

      <AddMemory total={memories.length} onAdded={() => router.refresh()} />

      <div className="mt-8 flex items-center justify-between gap-3">
        <div role="group" aria-label="Memory lists" className="flex gap-4">
          <TabButton active={tab === "memories"} onClick={() => setTab("memories")}>
            Memories ({approved.length})
          </TabButton>
          <TabButton active={tab === "suggestions"} onClick={() => setTab("suggestions")}>
            Suggestions ({suggested.length})
          </TabButton>
        </div>
        {memories.length > 0 ? (
          <Button variant="secondary" onClick={() => setConfirmAll(true)}>
            Forget all
          </Button>
        ) : null}
      </div>

      {off && memories.length > 0 ? (
        <p role="status" className="mt-3 type-body-sm text-muted-foreground">
          Not used while memory is off.
        </p>
      ) : null}
      {missing > 0 ? (
        <p role="status" className="mt-3 type-body-sm text-muted-foreground">
          {missing} of the memories that answer used {missing === 1 ? "is" : "are"} no longer kept.
        </p>
      ) : null}

      {tab === "memories" ? (
        approved.length === 0 ? (
          <p className="mt-4 type-body-md text-muted-foreground" data-testid="memory-empty">
            Nothing is remembered yet. Add a memory above, or choose “Remember this” on an assistant
            answer.
          </p>
        ) : (
          MEMORY_CATEGORIES.filter((c) => approved.some((m) => m.category === c)).map((c) => (
            <section key={c} className="mt-5" aria-labelledby={`memory-group-${c}`}>
              <h3 id={`memory-group-${c}`} className="type-label-caps text-muted-foreground">
                {CATEGORY_LABELS[c]}
              </h3>
              <ul className="mt-1" aria-label={`${CATEGORY_LABELS[c]} memories`}>
                {approved
                  .filter((m) => m.category === c)
                  .map((m) => (
                    <MemoryRow
                      key={m.id}
                      memory={m}
                      masterOff={off}
                      categoryOff={!prefs.categoriesEnabled[m.category]}
                      highlighted={highlightIds.includes(m.id)}
                      timeZone={timeZone}
                      nowMs={nowMs}
                      onForget={() => forget(m)}
                      onChanged={() => router.refresh()}
                    />
                  ))}
              </ul>
            </section>
          ))
        )
      ) : suggested.length === 0 ? (
        <p className="mt-4 type-body-md text-muted-foreground" data-testid="suggestions-empty">
          {prefs.suggestionsEnabled
            ? "No suggestions waiting. Open a note’s menu and choose “Suggest memories”."
            : "Suggestions are off. Turn on “Let AI suggest memories from a note” above to use them."}
        </p>
      ) : (
        <ul className="mt-2" aria-label="Suggested memories">
          {suggested.map((m) => (
            <SuggestionRow key={m.id} memory={m} onChanged={() => router.refresh()} />
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={confirmAll}
        onOpenChange={setConfirmAll}
        title="Forget everything?"
        description={`This deletes all ${memories.length} ${memories.length === 1 ? "memory" : "memories"} and suggestions now. It can’t be undone.`}
        confirmLabel="Forget all"
        destructive
        pending={busyAll}
        onConfirm={forgetAll}
      />
    </>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "flex h-11 cursor-pointer items-center border-b-2 type-body-md md:h-9",
        active
          ? "border-primary font-semibold text-foreground"
          : "border-transparent text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function AddMemory({ total, onAdded }: { total: number; onAdded: () => void }) {
  const [text, setText] = useState("");
  const [category, setCategory] = useState<MemoryCategory>("OTHER");
  const [busy, setBusy] = useState(false);
  const textId = useId();
  const categoryId = useId();

  async function add(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    const result = await addMemoryAction({ category, text });
    setBusy(false);
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    setText("");
    toast.success(result.data.merged ? "You already keep that." : "Added.");
    onAdded();
  }

  return (
    <form onSubmit={add} className="mt-8 space-y-3" aria-label="Add a memory">
      <h3 className="type-label-caps text-muted-foreground">Add a memory</h3>
      <div className="space-y-1">
        <Label htmlFor={textId}>What to remember</Label>
        <textarea
          id={textId}
          value={text}
          maxLength={MEMORY_MAX_CHARS}
          onChange={(e) => setText(e.target.value)}
          placeholder="I do my deep work in the morning"
          className="block min-h-16 w-full resize-y rounded-md border border-input bg-background px-3 py-2 type-body-md text-foreground placeholder:text-muted-foreground"
        />
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor={categoryId}>Category</Label>
          <NativeSelect
            id={categoryId}
            value={category}
            onChange={(e) => setCategory(e.target.value as MemoryCategory)}
          >
            {MEMORY_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABELS[c]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Button type="submit" disabled={busy || text.trim() === "" || total >= MEMORY_LIMIT}>
          Add memory
        </Button>
        <span className="type-body-sm text-muted-foreground">
          {total} of {MEMORY_LIMIT} kept
        </span>
      </div>
    </form>
  );
}

function sourceSummary(sources: SourceView[]): string {
  const notes = sources.filter((s) => s.type === "NOTE").length;
  const others = sources.filter((s) => s.type === "TASK" || s.type === "PROJECT").length;
  const parts: string[] = [];
  if (notes) parts.push(`${notes} ${notes === 1 ? "note" : "notes"}`);
  if (others) parts.push(`${others} ${others === 1 ? "item" : "items"}`);
  if (sources.some((s) => s.type === "CHAT")) parts.push("a conversation");
  if (sources.some((s) => s.type === "MANUAL") || parts.length === 0) parts.push("added by you");
  return `Source: ${parts.join(", ")}`;
}

function SourceList({ sources }: { sources: SourceView[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const detailed = sources.some(
    (s) => s.type === "NOTE" || s.type === "TASK" || s.type === "PROJECT",
  );
  if (!detailed) return <span>{sourceSummary(sources)}</span>;
  return (
    <span>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        className="cursor-pointer underline"
      >
        {sourceSummary(sources)}
      </button>
      {open ? (
        <ul id={id} className="mt-1 list-none pl-3" aria-label="Sources">
          {sources.map((s, i) => (
            <li key={i}>
              {s.type === "CHAT" ? (
                "From a conversation"
              ) : s.type === "MANUAL" ? (
                "Added by you"
              ) : s.available && s.id ? (
                <Link
                  href={
                    s.type === "NOTE"
                      ? `/notes/${s.id}`
                      : s.type === "TASK"
                        ? `/tasks/${s.id}`
                        : `/projects/${s.id}`
                  }
                  className="text-primary underline"
                >
                  {s.title || "Untitled"}
                </Link>
              ) : (
                "Source no longer available"
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </span>
  );
}

function MemoryRow({
  memory: m,
  masterOff,
  categoryOff,
  highlighted,
  timeZone,
  nowMs,
  onForget,
  onChanged,
}: {
  memory: MemoryView;
  masterOff: boolean;
  categoryOff: boolean;
  highlighted: boolean;
  timeZone: string;
  nowMs: number;
  onForget: () => void;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(m.text);
  const [busy, setBusy] = useState(false);
  const editId = useId();
  const notUsed = !m.enabled || masterOff || categoryOff;
  const why = masterOff
    ? "Not used while memory is off"
    : categoryOff
      ? "Not used: this category is off"
      : !m.enabled
        ? "Not used"
        : null;

  async function save() {
    setBusy(true);
    const result = await updateMemoryAction({ id: m.id, text: value });
    setBusy(false);
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    setEditing(false);
    onChanged();
  }

  async function toggle(enabled: boolean) {
    const result = await updateMemoryAction({ id: m.id, enabled });
    if (!result.ok) toast.error(result.error.message);
    else onChanged();
  }

  return (
    <li
      className={cn(
        "border-b border-border py-3",
        highlighted && "bg-primary-subtle",
        notUsed && "text-muted-foreground",
      )}
      data-testid="memory-row"
    >
      {editing ? (
        <div className="space-y-2">
          <Label htmlFor={editId} className="sr-only">
            Edit memory
          </Label>
          <textarea
            id={editId}
            value={value}
            maxLength={MEMORY_MAX_CHARS}
            onChange={(e) => setValue(e.target.value)}
            className="block min-h-16 w-full resize-y rounded-md border border-input bg-background px-3 py-2 type-body-md text-foreground"
          />
          <div className="flex gap-2">
            <Button onClick={() => void save()} disabled={busy || value.trim() === ""}>
              Save
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setValue(m.text);
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <p className="type-body-md whitespace-pre-wrap" data-testid="memory-text">
          {m.text}
        </p>
      )}
      <p className="mt-1 type-body-sm text-muted-foreground">
        <SourceList sources={m.sources} />
        {" · "}
        {m.useCount > 0 && m.lastUsedAt
          ? `Used ${m.useCount} ${m.useCount === 1 ? "time" : "times"}, last ${formatAgo(new Date(m.lastUsedAt), new Date(nowMs), timeZone)}`
          : "Not used yet"}
        {highlighted ? " · Used in that answer" : ""}
        {why ? ` · ${why}` : ""}
      </p>
      {!editing ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button variant="ghost" onClick={() => setEditing(true)} aria-label={`Edit: ${m.text}`}>
            Edit
          </Button>
          <Button variant="ghost" onClick={onForget} aria-label={`Forget: ${m.text}`}>
            Forget
          </Button>
          <span className="ml-auto inline-flex items-center gap-2">
            <span className="type-body-sm" aria-hidden>
              {m.enabled ? "On" : "Off"}
            </span>
            <Switch
              checked={m.enabled}
              onCheckedChange={(v) => void toggle(v)}
              aria-label={`Use this memory: ${m.text}`}
            />
          </span>
        </div>
      ) : null}
    </li>
  );
}

function SuggestionRow({ memory: m, onChanged }: { memory: MemoryView; onChanged: () => void }) {
  const word = confidenceWord(m.confidence);
  async function keep() {
    const result = await keepSuggestionAction({ id: m.id });
    if (!result.ok) toast.error(result.error.message);
    else {
      toast.success("Kept.");
      onChanged();
    }
  }
  async function dismiss() {
    // A suggestion has nothing to recover, so no Undo: it is deleted now.
    const result = await dismissSuggestionAction({ id: m.id });
    if (!result.ok) toast.error(result.error.message);
    else onChanged();
  }
  return (
    <li className="border-b border-border py-3" data-testid="suggestion-row">
      <p className="type-body-md">{m.text}</p>
      <p className="mt-1 type-body-sm text-muted-foreground">
        {CATEGORY_LABELS[m.category]}
        {word ? ` · ${word}` : ""} · <SourceList sources={m.sources} />
      </p>
      <div className="mt-2 flex gap-2">
        <Button onClick={() => void keep()} aria-label={`Keep: ${m.text}`}>
          Keep
        </Button>
        <Button
          variant="secondary"
          onClick={() => void dismiss()}
          aria-label={`Dismiss: ${m.text}`}
        >
          Dismiss
        </Button>
      </div>
    </li>
  );
}
