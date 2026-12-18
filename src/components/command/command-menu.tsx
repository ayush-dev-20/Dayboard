"use client";

import { Button } from "@/components/ui/button";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Command } from "cmdk";
import { pathLabel } from "@/lib/notes/tree";
import { Dialog as DialogPrimitive } from "radix-ui";
import {
  BookOpen,
  CheckSquare,
  CircleCheck,
  FileText,
  Folder,
  History,
  MessageCircleQuestion,
  StickyNote,
  Plus,
  Search,
  Shapes,
  Tag as TagIcon,
} from "lucide-react";
import { toast } from "sonner";
import { openTemplatePicker } from "@/components/templates/template-picker";
import { openDrawWithAi } from "@/components/canvases/draw-with-ai-host";
import { runAutomationNow, setAutomationEnabled } from "@/actions/automations";
import { AskPanel } from "@/components/ai/ask-panel";
import { createThread, titleFrom } from "@/components/assistant/threads";
import { useAIStream } from "@/components/ai/use-ai";
import { Kbd } from "@/components/ui/kbd";
import { useVoiceAvailable } from "@/components/voice/use-voice-available";
import { requestVoice } from "@/components/voice/voice-context";
import { availableCommands, commandById, inGroups } from "@/lib/commands/registry";
import { commandsFirst, matchCommands, parseCommandQuery } from "@/lib/commands/match";
import { readRecentCommands, rememberCommand } from "@/lib/commands/recents";
import { routeKind } from "@/lib/commands/route";
import {
  GROUP_LABELS,
  type ActionId,
  type Command as CommandDef,
  type CommandContext as CommandCtx,
} from "@/lib/commands/types";
import type { AutomationPick } from "@/modules/automations/queries";
import { createAndOpen } from "./command-actions";
import { runPageCommand, usePageCommandIds } from "./page-commands";
import { AutomationPickStep, InputStep } from "./command-steps";
import { useWorkspace } from "@/components/workspace/workspace-context";
import { ProjectToken } from "@/components/workspace/tokens";
import { SINGLE_KEY_SHORTCUTS } from "@/lib/shortcuts";
import { forgetSearches, readRecentSearches, rememberSearch } from "@/lib/search/recent";
import { openParam, pruneRecentItems, readRecentItems } from "@/lib/search/recent-items";
import { looksLikeQuestion, parseQuery } from "@/lib/search/query";
import {
  SEARCH_TYPES,
  type SearchHit,
  type SearchResults,
  type SearchType,
} from "@/lib/search/types";
import { cn } from "@/lib/utils";
import { saveToInbox } from "./capture";
import { CaptureBox } from "./capture-box";
import type { CommandMode } from "./command-context";

const SEARCH_GROUP_LABELS: Record<SearchType, string> = {
  task: "Tasks",
  todo: "Todos",
  note: "Notes",
  canvas: "Canvases",
  project: "Projects",
  tag: "Tags",
};

const ICONS = {
  task: CheckSquare,
  todo: CircleCheck,
  note: FileText,
  canvas: Shapes,
  project: Folder,
  tag: TagIcon,
} as const;

const ROW =
  "flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-2 type-body-md data-[selected=true]:bg-primary-subtle md:min-h-9";
const GROUP_CLASS =
  "[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:pb-1";

// The order the pinned "Quick actions" appear in: making things first, then AI, then places to go.
const QUICK_ORDER = ["context", "create", "ai", "navigate", "automate"] as const;
// On a phone the empty state shows this many until "More commands" is pressed (V3 feature 11 §4).
const PHONE_LIMIT = 5;

function Heading({ children }: { children: React.ReactNode }) {
  return <span className="type-label-caps text-muted-foreground">{children}</span>;
}

/** One command, as a row. Plain text with an icon; a shortcut or hint on the right. */
function CommandRow({
  command,
  ctx,
  onRun,
}: {
  command: CommandDef;
  ctx: CommandCtx;
  onRun: (command: CommandDef) => void;
}) {
  const Icon = command.icon;
  const hint = command.hint?.(ctx) ?? null;
  return (
    <Command.Item
      value={`command:${command.id}`}
      keywords={command.keywords ? [...command.keywords] : undefined}
      onSelect={() => onRun(command)}
      className={ROW}
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
      <span className="min-w-0 flex-1 truncate">{command.title}</span>
      {hint ? <span className="type-body-sm text-muted-foreground">{hint}</span> : null}
      {command.shortcut ? (
        // Display only: the row's name stays the command's title.
        <Kbd aria-hidden className="max-md:hidden">
          {SINGLE_KEY_SHORTCUTS[command.shortcut].label}
        </Kbd>
      ) : null}
    </Command.Item>
  );
}

type Props = { mode: CommandMode; onModeChange: (mode: CommandMode) => void; onClose: () => void };

function HitRow({ hit, onSelect }: { hit: SearchHit; onSelect: (hit: SearchHit) => void }) {
  const Icon = hit.journalDate ? BookOpen : hit.stickyCanvasId ? StickyNote : ICONS[hit.type];
  return (
    <Command.Item
      value={`${hit.type}:${hit.id}`}
      onSelect={() => onSelect(hit)}
      className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-2 type-body-md data-[selected=true]:bg-primary-subtle md:min-h-9"
    >
      <span aria-hidden className="inline-flex w-5 shrink-0 justify-center">
        {hit.emoji ?? <Icon className="size-4 text-muted-foreground" strokeWidth={1.5} />}
      </span>
      <span className="min-w-0 flex-1 truncate">
        {hit.path.length > 0 ? (
          <span className="text-muted-foreground">{pathLabel(hit.path)} / </span>
        ) : null}
        {hit.title}
        {hit.snippet ? (
          <span className="ml-2 type-body-sm text-muted-foreground">
            {hit.snippet.before}
            <mark className="rounded-[2px] bg-primary-subtle px-0.5 text-foreground">
              {hit.snippet.match}
            </mark>
            {hit.snippet.after}
          </span>
        ) : null}
        {hit.journalDate ? (
          <span className="ml-2 type-label-caps text-muted-foreground">Journal</span>
        ) : null}
        {hit.stickyCanvasId ? (
          <span className="ml-2 type-label-caps text-muted-foreground">Sticky note</span>
        ) : null}
        {hit.archived ? (
          <span className="ml-2 type-label-caps text-muted-foreground">Archived</span>
        ) : null}
        {hit.type === "tag" ? (
          <span className="ml-2 type-body-sm text-muted-foreground">
            {hit.taskCount} {hit.taskCount === 1 ? "task" : "tasks"}, {hit.noteCount}{" "}
            {hit.noteCount === 1 ? "note" : "notes"}
          </span>
        ) : null}
      </span>
      {hit.project ? <ProjectToken project={hit.project} className="max-w-32 shrink-0" /> : null}
    </Command.Item>
  );
}

/**
 * The one command menu: Search (default) and Create, with quick capture one keystroke away. Search
 * results come from `/api/search` (150 ms debounce, the previous request is cancelled by the next
 * keystroke). Built on cmdk; filtering happens on the server, so cmdk's own filter is off.
 * "Ask" (feature 05) streams an answer from the person's own workspace; it is only offered when AI
 * is available and switched on.
 */
export function CommandMenu({ mode, onModeChange, onClose }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const { aiEnabled, agentEnabled, commandFeatures, pendingApprovals } = useWorkspace();
  const voiceAvailable = useVoiceAvailable();
  const pageIds = usePageCommandIds();
  // What may be offered right now (availability only: the server still decides, §6).
  const ctx = useMemo<CommandCtx>(
    () => ({
      aiEnabled,
      agentEnabled,
      voiceEnabled: voiceAvailable,
      sharing: commandFeatures.sharing,
      mcp: commandFeatures.mcp,
      calendar: commandFeatures.calendar,
      pendingApprovals,
      route: routeKind(pathname),
      page: pageIds,
    }),
    [aiEnabled, agentEnabled, voiceAvailable, commandFeatures, pendingApprovals, pathname, pageIds],
  );
  const available = useMemo(() => availableCommands(ctx), [ctx]);
  const known = (id: string) => commandById(id) !== undefined;
  // The last five commands run on this device. The menu mounts only while open, so this starts fresh each time.
  const [recentIds, setRecentIds] = useState<string[]>(() => readRecentCommands(known));
  // The second step of a command (a picker or a line of text), or none.
  const [step, setStep] = useState<CommandDef | null>(null);
  const [compact] = useState(() => window.matchMedia("(max-width: 767px)").matches);
  const [showAll, setShowAll] = useState(false);
  const ask = useAIStream("/api/ai/ask");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResults | null>(null);
  const [recent, setRecent] = useState<SearchHit[]>([]);
  // Mounted only while open, so these start fresh every time.
  const [searches, setSearches] = useState<string[]>(() => readRecentSearches());
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abort = useRef<AbortController | null>(null);
  const parsed = parseQuery(query);

  // Recent items are loaded as soon as the menu opens.
  useEffect(() => {
    const controller = new AbortController();
    // The items opened last live in this browser; the server keeps only the ones that still exist.
    const open = openParam(readRecentItems());
    const url = open
      ? `/api/search?recent=1&open=${encodeURIComponent(open)}`
      : "/api/search?recent=1";
    void fetch(url, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          body: {
            recent?: SearchHit[];
            kept?: { type: "task" | "note" | "project"; id: string }[];
          } | null,
        ) => {
          setRecent(body?.recent ?? []);
          if (open && body?.kept) pruneRecentItems(body.kept);
        },
      )
      .catch(() => {});
    return () => controller.abort();
  }, []);

  function search(text: string) {
    if (timer.current) clearTimeout(timer.current);
    abort.current?.abort();
    if (!parseQuery(text).ok) {
      setResults(null);
      setFailed(false);
      return;
    }
    timer.current = setTimeout(async () => {
      const controller = new AbortController();
      abort.current = controller;
      try {
        const response = await fetch(`/api/search?q=${encodeURIComponent(text)}`, {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("search failed");
        const body = (await response.json()) as { results: SearchResults | null };
        setResults(body.results);
        setFailed(false);
      } catch (error) {
        if ((error as Error).name !== "AbortError") setFailed(true);
      }
    }, 150);
  }

  // Without AI there is no Ask tab, and a stale Ask request (AI switched off while open) falls back.
  const modes: readonly CommandMode[] = aiEnabled
    ? (["search", "ask", "create"] as const)
    : (["search", "create"] as const);
  const asking = mode === "ask" && aiEnabled;

  function submitQuestion() {
    const question = query.trim();
    if (question.length < 2) return;
    ask.run({ question });
  }

  function close() {
    if (timer.current) clearTimeout(timer.current);
    abort.current?.abort();
    setQuery("");
    setResults(null);
    onClose();
  }

  // Continues the question and its answer as a conversation on the Assistant page (feature 11 §2).
  function openInAssistant() {
    if (ask.state.status !== "complete") return;
    const { text, sources, quotes } = ask.state.data;
    const at = Date.now();
    createThread({
      title: titleFrom(query),
      messages: [
        { id: crypto.randomUUID(), role: "user", text: query.trim(), at },
        { id: crypto.randomUUID(), role: "assistant", text, at: at + 1, sources, quotes },
      ],
    });
    close();
    router.push("/assistant");
  }

  function go(href: string) {
    rememberSearch(query);
    close();
    router.push(href);
  }

  // Leaving for a page: not a search, so it is not added to Recent searches.
  function leave(href: string) {
    close();
    router.push(href);
  }

  function runAction(id: ActionId) {
    switch (id) {
      case "capture":
        onModeChange("capture");
        break;
      case "voice":
        close();
        requestVoice();
        break;
      case "ask":
        onModeChange("ask");
        break;
      case "new-canvas":
      case "new-template":
      case "new-automation":
        close();
        void createAndOpen(id).then((out) => {
          if (out.ok) router.push(out.href);
          else toast.error(out.message);
        });
        break;
    }
  }

  // Running a command closes the menu, then acts. A failure is a toast with the plain message, never a half-open menu (§3).
  function run(command: CommandDef) {
    setRecentIds(rememberCommand(command.id, known));
    const how = command.run;
    switch (how.type) {
      case "href":
        leave(how.href);
        break;
      case "action":
        runAction(how.id);
        break;
      case "page": {
        close();
        // Radix hands focus back to the page as the menu unmounts; wait a beat so a dialog the page opens keeps it.
        window.setTimeout(() => {
          if (!runPageCommand(how.id)) toast("That isn't available on this page.");
        }, 60);
        break;
      }
      case "pick":
        if (how.picker === "template") {
          // The template picker is its own dialog, shared with the Notes and Templates pages: close this one first.
          close();
          openTemplatePicker();
        } else {
          setStep(command);
        }
        break;
      case "input":
        setStep(command);
        break;
    }
  }

  function submitInput(command: CommandDef, text: string) {
    close();
    if (command.run.type !== "input") return;
    if (command.run.input === "agent-goal") {
      // The goal is only put in the form on the Assistant page: nothing runs until the person starts it there.
      router.push(`/assistant?mode=run&goal=${encodeURIComponent(text.slice(0, 1000))}`);
    } else {
      window.setTimeout(() => openDrawWithAi(text), 60);
    }
  }

  function chooseAutomation(command: CommandDef, pick: AutomationPick) {
    close();
    if (command.run.type !== "pick") return;
    const picker = command.run.picker;
    void (async () => {
      if (picker === "automation-run") {
        const result = await runAutomationNow({ id: pick.id });
        if (result.ok) {
          toast(`Started “${pick.name}”.`, {
            action: {
              label: "See activity",
              onClick: () => router.push("/automations?tab=activity"),
            },
          });
        } else toast.error(result.error.message);
        return;
      }
      const enabled = picker === "automation-enable";
      const result = await setAutomationEnabled({ id: pick.id, enabled });
      if (result.ok) toast(`“${pick.name}” is ${enabled ? "on" : "off"}.`);
      else toast.error(result.error.message);
    })();
  }

  async function captureTyped() {
    const text = query.trim();
    if (!text) return;
    close();
    const attempt = async (): Promise<void> => {
      const result = await saveToInbox(text);
      if (result.ok) toast("Saved to Inbox.");
      else {
        // The menu is already closed, so the words travel with the Retry button instead of being lost.
        toast.error("Couldn't save to Inbox.", {
          action: { label: "Retry", onClick: () => void attempt() },
        });
      }
    };
    await attempt();
  }

  const rows = results ? SEARCH_TYPES.filter((t) => results[t].length > 0) : [];
  const typed = query.trim().length > 0;
  const { commandsOnly, text } = parseCommandQuery(query);
  const searching = mode === "search" && !commandsOnly;

  // What the empty state and each mode list (§3). Context commands always lead; recents come next.
  const context = available.filter((c) => c.group === "context");
  const recentCommands = recentIds
    .map((id) => available.find((c) => c.id === id))
    .filter((c): c is CommandDef => c !== undefined && c.group !== "context");
  const quick = available
    .filter((c) => c.quick && c.group !== "context" && !recentCommands.includes(c))
    .sort((a, b) => QUICK_ORDER.indexOf(a.group) - QUICK_ORDER.indexOf(b.group));
  const quickShown = compact && !showAll ? quick.slice(0, PHONE_LIMIT) : quick;
  // Create mode: the making commands, and typing narrows them.
  const creatable = available.filter((c) => c.group === "create" || (c.group === "ai" && c.quick));
  const createList = typed && !commandsOnly ? matchCommands(creatable, text) : creatable;
  // Search mode with text: matching commands, and whether they come before the hits.
  const matched = typed && (searching || commandsOnly) ? matchCommands(available, text) : [];
  const topCommands = commandsOnly ? matched : matched.slice(0, 6);
  const commandsLead = searching && commandsFirst(available, text);

  const stepTitle = step ? (step.stepTitle ?? step.title) : null;

  const commandsGroup =
    searching && typed && topCommands.length > 0 ? (
      <Command.Group heading={<Heading>Commands</Heading>} className={GROUP_CLASS}>
        {topCommands.map((c) => (
          <CommandRow key={c.id} command={c} ctx={ctx} onRun={run} />
        ))}
      </Command.Group>
    ) : null;

  return (
    <DialogPrimitive.Root open onOpenChange={(next) => !next && close()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-70 bg-scrim duration-200 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            // The input inside takes focus itself.
            if (mode === "capture") e.preventDefault();
          }}
          onEscapeKeyDown={(e) => {
            // Esc goes back one step; at the first step it closes, as before (§3).
            if (step) {
              e.preventDefault();
              setStep(null);
            }
          }}
          className={cn(
            "fixed z-70 flex flex-col overflow-hidden bg-overlay text-foreground outline-none float-surface",
            // Fade and scale 0.98 → 1 in 160ms.
            "duration-160 ease-(--ease-enter) data-[state=open]:animate-in data-[state=open]:fade-in-0 motion-safe:md:data-[state=open]:zoom-in-98",
            // Phone: the whole screen. Larger: a centered dialog near the top.
            "max-md:inset-0 md:top-32 md:left-1/2 md:max-h-[min(560px,calc(100dvh-10rem))] md:w-[640px] md:max-w-[calc(100vw-32px)] md:-translate-x-1/2 md:rounded-lg md:shadow-float md:dark:border md:dark:border-border",
          )}
        >
          <DialogPrimitive.Title className="sr-only">
            {mode === "capture" ? "Quick capture" : (stepTitle ?? "Search, ask or create")}
          </DialogPrimitive.Title>

          {mode === "capture" ? (
            <CaptureBox initialText={query} onDone={close} onClose={close} />
          ) : step && step.run.type === "pick" ? (
            <AutomationPickStep
              command={step}
              picker={step.run.picker}
              onBack={() => setStep(null)}
              onChoose={(pick) => chooseAutomation(step, pick)}
            />
          ) : step ? (
            <InputStep
              command={step}
              initial=""
              onBack={() => setStep(null)}
              onSubmit={(value) => submitInput(step, value)}
            />
          ) : (
            <Command
              shouldFilter={false}
              loop
              label="Search, ask or create"
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void captureTyped();
                } else if (e.key === "Enter" && asking) {
                  e.preventDefault();
                  submitQuestion();
                } else if (e.key === "Tab") {
                  // Tab moves between Search, Ask (when AI is on) and Create.
                  e.preventDefault();
                  const at = modes.indexOf(mode);
                  onModeChange(modes[(at + 1) % modes.length]!);
                }
              }}
              className="flex min-h-0 flex-1 flex-col"
            >
              <div className="flex items-center gap-3 border-b border-border px-4">
                <Search
                  className="size-4 shrink-0 text-muted-foreground"
                  strokeWidth={1.5}
                  aria-hidden
                />
                <Command.Input
                  autoFocus
                  value={query}
                  onValueChange={(value) => {
                    setQuery(value);
                    // A leading > means commands only: nothing is searched.
                    if (!asking) search(parseCommandQuery(value).commandsOnly ? "" : value);
                  }}
                  placeholder={
                    mode === "create"
                      ? "Create something…"
                      : asking
                        ? "Ask about your workspace"
                        : "Search, ask or create"
                  }
                  className="h-12 min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-muted-foreground md:text-[14px]"
                />
                <Kbd>esc</Kbd>
              </div>

              <div
                role="tablist"
                aria-label="Mode"
                className="flex gap-4 border-b border-border px-4"
              >
                {modes.map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="tab"
                    aria-selected={mode === m}
                    onClick={() => onModeChange(m)}
                    className={cn(
                      "-mb-px h-10 border-b-2 type-body-md capitalize",
                      mode === m
                        ? "border-primary font-semibold text-foreground"
                        : "border-transparent text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {m}
                  </button>
                ))}
              </div>

              {asking ? (
                <div className="max-h-[min(420px,calc(100dvh-14rem))] min-h-0 overflow-y-auto max-md:max-h-none max-md:flex-1">
                  <AskPanel
                    state={ask.state}
                    onRetry={ask.retry}
                    onDismiss={ask.reset}
                    onOpen={(href) => go(href)}
                    onOpenInAssistant={openInAssistant}
                  />
                </div>
              ) : null}

              <Command.List
                hidden={asking}
                className="max-h-[min(380px,calc(100dvh-14rem))] min-h-0 overflow-y-auto p-2 max-md:max-h-none max-md:flex-1"
              >
                {typed && !commandsOnly && commandsLead ? commandsGroup : null}

                {typed && !commandsOnly ? (
                  <Command.Item
                    value="capture"
                    onSelect={() => void captureTyped()}
                    className={ROW}
                  >
                    <Plus
                      className="size-4 shrink-0 text-muted-foreground"
                      strokeWidth={1.5}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1 truncate">
                      Capture “{query.trim()}” to Inbox
                    </span>
                    <Kbd className="max-md:hidden">⌘↵</Kbd>
                  </Command.Item>
                ) : null}

                {/* The page's own commands lead whenever the field is empty (§3). */}
                {!typed && context.length > 0 && mode !== "ask" ? (
                  <Command.Group
                    heading={<Heading>{GROUP_LABELS.context}</Heading>}
                    className={GROUP_CLASS}
                  >
                    {context.map((c) => (
                      <CommandRow key={c.id} command={c} ctx={ctx} onRun={run} />
                    ))}
                  </Command.Group>
                ) : null}

                {!typed && mode !== "ask" && recentCommands.length > 0 ? (
                  <Command.Group
                    heading={<Heading>Recent commands</Heading>}
                    className={GROUP_CLASS}
                  >
                    {recentCommands.map((c) => (
                      <CommandRow key={c.id} command={c} ctx={ctx} onRun={run} />
                    ))}
                  </Command.Group>
                ) : null}

                {mode === "create" ? (
                  <Command.Group heading={<Heading>Create</Heading>} className={GROUP_CLASS}>
                    {createList.map((c) => (
                      <CommandRow key={c.id} command={c} ctx={ctx} onRun={run} />
                    ))}
                  </Command.Group>
                ) : null}

                {mode === "search" && !typed && quickShown.length > 0 ? (
                  <Command.Group heading={<Heading>Quick actions</Heading>} className={GROUP_CLASS}>
                    {quickShown.map((c) => (
                      <CommandRow key={c.id} command={c} ctx={ctx} onRun={run} />
                    ))}
                    {compact && !showAll && quick.length > PHONE_LIMIT ? (
                      <Button
                        variant="secondary"
                        // Keep the focus in the field, so typing still works after it is pressed.
                        onPointerDown={(e) => e.preventDefault()}
                        onClick={() => setShowAll(true)}
                        className="mx-2 mt-1"
                      >
                        More commands
                      </Button>
                    ) : null}
                  </Command.Group>
                ) : null}

                {/* "> " shows commands only, across every group (§3). */}
                {commandsOnly && text === ""
                  ? inGroups(available).map((g) => (
                      <Command.Group
                        key={g.group}
                        heading={<Heading>{GROUP_LABELS[g.group]}</Heading>}
                        className={GROUP_CLASS}
                      >
                        {g.commands.map((c) => (
                          <CommandRow key={c.id} command={c} ctx={ctx} onRun={run} />
                        ))}
                      </Command.Group>
                    ))
                  : null}
                {commandsOnly && text !== "" ? (
                  <Command.Group heading={<Heading>Commands</Heading>} className={GROUP_CLASS}>
                    {topCommands.map((c) => (
                      <CommandRow key={c.id} command={c} ctx={ctx} onRun={run} />
                    ))}
                  </Command.Group>
                ) : null}
                {commandsOnly && text !== "" ? (
                  <p
                    className={cn(
                      "px-2 py-2 type-body-sm text-muted-foreground",
                      topCommands.length > 0 && "sr-only",
                    )}
                    role="status"
                  >
                    {topCommands.length === 0
                      ? `No command matches “${text}”.`
                      : `${topCommands.length} ${topCommands.length === 1 ? "command" : "commands"}`}
                  </p>
                ) : null}

                {mode === "search" && !typed && searches.length > 0 ? (
                  <Command.Group
                    heading={<Heading>Recent searches</Heading>}
                    className={GROUP_CLASS}
                  >
                    {searches.map((s) => (
                      <Command.Item
                        key={s}
                        value={`recent-search:${s}`}
                        onSelect={() => {
                          setQuery(s);
                          search(s);
                        }}
                        className={ROW}
                      >
                        <History
                          className="size-4 text-muted-foreground"
                          strokeWidth={1.5}
                          aria-hidden
                        />{" "}
                        {s}
                      </Command.Item>
                    ))}
                    <Button
                      variant="secondary"
                      onClick={() => {
                        forgetSearches();
                        setSearches([]);
                      }}
                      className="mx-2 mt-1"
                    >
                      Clear recent searches
                    </Button>
                  </Command.Group>
                ) : null}

                {mode === "search" && !typed && recent.length > 0 ? (
                  <Command.Group heading={<Heading>Recent items</Heading>} className={GROUP_CLASS}>
                    {recent.map((hit) => (
                      <HitRow
                        key={`${hit.type}:${hit.id}`}
                        hit={hit}
                        onSelect={(h) => go(h.href)}
                      />
                    ))}
                  </Command.Group>
                ) : null}

                {searching && typed
                  ? rows.map((type) => (
                      <Command.Group
                        key={type}
                        heading={<Heading>{SEARCH_GROUP_LABELS[type]}</Heading>}
                        className={GROUP_CLASS}
                      >
                        {results![type].map((hit) => (
                          <HitRow
                            key={`${hit.type}:${hit.id}`}
                            hit={hit}
                            onSelect={(h) => go(h.href)}
                          />
                        ))}
                      </Command.Group>
                    ))
                  : null}

                {typed && !commandsOnly && !commandsLead ? commandsGroup : null}

                {/* A visible way into Ask, without a new global key: a sentence-like query offers it last. */}
                {searching && aiEnabled && looksLikeQuestion(query) ? (
                  <Command.Group heading={<Heading>Ask</Heading>} className={GROUP_CLASS}>
                    <Command.Item
                      value="ask-workspace"
                      onSelect={() => {
                        onModeChange("ask");
                        ask.run({ question: query.trim() });
                      }}
                      className={ROW}
                    >
                      <MessageCircleQuestion
                        className="size-4 shrink-0 text-muted-foreground"
                        strokeWidth={1.5}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1 truncate">
                        Ask your workspace: “{query.trim()}”
                      </span>
                      <Kbd className="max-md:hidden">↵</Kbd>
                    </Command.Item>
                  </Command.Group>
                ) : null}

                {searching &&
                typed &&
                parsed.ok &&
                results &&
                results.total === 0 &&
                topCommands.length === 0 &&
                !failed ? (
                  <p className="px-2 py-2 type-body-sm text-muted-foreground" role="status">
                    Nothing matches “{parsed.q}”.
                  </p>
                ) : null}
                {searching && typed && !parsed.ok && parsed.reason === "too_short" ? (
                  <p className="px-2 py-2 type-body-sm text-muted-foreground">
                    Keep typing to search.
                  </p>
                ) : null}
                {mode === "create" && typed && createList.length === 0 ? (
                  <p className="px-2 py-2 type-body-sm text-muted-foreground" role="status">
                    No create command matches “{text}”.
                  </p>
                ) : null}
                {failed && searching ? (
                  <p role="alert" className="px-2 py-2 type-body-sm text-destructive">
                    Search isn’t responding. You can still capture this to Inbox.
                  </p>
                ) : null}
              </Command.List>

              {searching && typed && results && results.total > 0 ? (
                <div className="border-t border-border px-4 py-2">
                  <Button
                    variant="secondary"
                    onClick={() => go(`/search?q=${encodeURIComponent(query.trim())}`)}
                  >
                    See all results on the Search page
                  </Button>
                </div>
              ) : null}
            </Command>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
