"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Editor } from "@tiptap/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Archive,
  ArrowLeft,
  CircleAlert,
  Copy,
  Download,
  Ellipsis,
  FilePlus2,
  FileText,
  Folder,
  FolderInput,
  Info,
  MessageSquare,
  SmilePlus,
  Sparkles,
  Tag,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { callAI } from "@/components/ai/ai-client";
import {
  archiveNote,
  createNote,
  deleteNote,
  loadNoteChildren,
  restoreNote,
  updateNoteMeta,
} from "@/actions/notes";
import { assignToProject } from "@/actions/projects";
import { setNoteTags } from "@/actions/tags";
import { createTasksBatch } from "@/actions/tasks";
import { GeneratePanel, type GenerateResult } from "@/components/ai/generate-panel";
import { TasksPreviewDialog } from "@/components/ai/tasks-preview-dialog";
import { useAICall, useAIStream } from "@/components/ai/use-ai";
import { useWorkspace } from "@/components/workspace/workspace-context";
import { DoneOnThisDay } from "@/components/journal/done-on-this-day";
import { journalTitle } from "@/lib/dates/journal";
import { doneDocument } from "@/lib/journal/done-doc";
import type { DoneOnDay } from "@/lib/journal/dto";
import { insertSummary, parseSummary } from "@/lib/ai/summary";
import type { PreviewTask } from "@/lib/ai/tasks-output";
import { EmojiButton } from "@/components/emoji/emoji-picker";
import {
  appendDoc,
  insertDocAtCursor,
  replaceAll,
  type ApplyResult,
} from "@/components/editor/ai-apply";
import { RichTextEditor } from "@/components/editor/rich-text-editor";
import { SharedBadge, type ShareAccess } from "@/components/sharing/shared-badge";
import { ShareButton } from "@/components/sharing/share-dialog";
import { copyFlavours, copyToClipboard, type CopyKind } from "@/components/editor/copy-note";
import { pasteSingleLine } from "@/components/editor/single-line-paste";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import {
  ExpandableDialogActions,
  useExpandableDialog,
} from "@/components/layout/expandable-dialog";
import { PageContainer } from "@/components/layout/page-container";
import { makeSubNote } from "@/components/editor/blocks/note-create";
import { MoveNoteDialog } from "@/components/notes/tree/move-note-dialog";
import { NotesTreeSheet } from "@/components/notes/tree/notes-tree-sheet";
import { SaveState } from "@/components/tasks/description-editor";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ProjectPicker } from "@/components/workspace/project-picker";
import { TagPicker } from "@/components/workspace/tag-picker";
import { useIsClient } from "@/hooks/use-browser";
import type { SaveStatus } from "@/hooks/use-autosave";
import { isEmptyDoc } from "@/lib/editor/projection";
import { usePageCommands } from "@/components/command/page-commands";
import { downloadTextFile, markdownFile, printPathFor } from "@/lib/notes/export";
import type { TiptapDoc } from "@/lib/editor/types";
import { clearDraft, readDraft, writeDraft } from "@/lib/notes/draft";
import { subNotesWord } from "@/lib/notes/cascade";
import type { BacklinkDTO, LinkedTaskDTO, NoteChildDTO, NoteDTO } from "@/lib/notes/dto";
import { collectNoteRefs } from "@/lib/notes/links";
import type { NoteSaveState } from "@/lib/notes/save-state";
import type { ProjectRef } from "@/lib/projects/dto";
import type { TagDTO } from "@/lib/tags";
import { cn } from "@/lib/utils";
import { RelatedPanel } from "@/components/assistant/related-panel";
import { AskAboutMenuItem } from "@/components/assistant/ask-about";
import { AttachmentsSection } from "@/components/files/attachments-section";
import { BacklinksPanel } from "./backlinks-panel";
import { LinkedTasks } from "./linked-tasks";
import { NoteBreadcrumb } from "./note-breadcrumb";
import { emitNoteEvent, onNoteEvent } from "./note-events";
import { SubNotesSection } from "./sub-notes-section";
import { clientNoteRefs } from "./note-refs";
import { SummaryPanel } from "./note-ai";
import { NoteCommentsPanel } from "@/components/comments/note-comments-panel";
import { useThreads } from "@/components/comments/use-threads";
import {
  BlockComments,
  blockOfSelection,
  refreshBlockComments,
} from "@/components/editor/blocks/block-comments";
import { blockIdsInJson } from "@/lib/editor/block-ids";
import { LivePresence } from "./live-presence";
import { useLiveNote } from "./use-live-note";
import { useNoteSync, type NoteSync } from "./use-note-sync";

type Props = {
  /** The saved note, or null for `/notes/new` (nothing exists until the first keystroke). */
  note: NoteDTO | null;
  /** For a new note: the project it starts in and the task it is linked to. */
  start?: { project: ProjectRef | null; linkTaskId: string | null; ai?: boolean };
  /** What links to this note (V2 feature 07 §4), read on the server with the note. */
  backlinks?: BacklinkDTO[];
  /**
   * A journal entry (V3 feature 02): the note page for one day. `note` is null for today's entry before anything is
   * typed. Back goes to Journal, the sub-note and Move to actions are not offered, and the day's finished work is
   * listed under the text.
   */
  journal?: { date: string; done: DoneOnDay; timeZone: string; startDoc?: TiptapDoc | null };
  /** Present when sharing is on: the person's role on this note and who owns it (V3 feature 04). */
  access?: ShareAccess;
  /** Live editing (V3 feature 05): the server says this note can be edited together, and who is looking. */
  collab?: { enabled: boolean; user: { id: string; name: string } };
  /** A comment to bring into view (from a notification or email link): the panel opens on its thread. */
  focusCommentId?: string | null;
};

const subscribeOnline = (notify: () => void) => {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
};

function Banner({
  tone,
  children,
  actions,
}: {
  tone: "warning" | "info";
  children: React.ReactNode;
  actions?: React.ReactNode;
}) {
  const Icon = tone === "warning" ? CircleAlert : Info;
  return (
    <div
      role="status"
      className={cn(
        "mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md px-4 py-3 type-body-md",
        tone === "warning" ? "bg-warning-subtle text-foreground" : "bg-primary-subtle text-primary",
      )}
    >
      <Icon className="size-4 shrink-0" strokeWidth={1.5} aria-hidden />
      <p className="min-w-0 flex-1">{children}</p>
      {actions ? <div className="flex items-center gap-4">{actions}</div> : null}
    </div>
  );
}

function saveStatus(state: NoteSaveState): SaveStatus {
  switch (state.phase) {
    case "saving":
      return "saving";
    case "saved":
      return "saved";
    case "failed":
      return "failed";
    default:
      return "idle";
  }
}

/**
 * The full-page note editor, for new and existing notes alike. A new note is created on the first
 * change, then the address bar is updated without remounting, so the cursor never moves.
 */
export function NoteEditor({
  note,
  start,
  backlinks = [],
  journal,
  access,
  collab,
  focusCommentId,
}: Props) {
  const isOwner = !access || access.role === "OWNER";
  // A viewer or commenter reads; an editor writes the text but does not run the note (move, tags, share).
  const readOnly = Boolean(access) && (access!.role === "VIEWER" || access!.role === "COMMENTER");
  const router = useRouter();
  // Inside the peek dialog (Today): no back arrow or tree button, the dialog's own buttons, and Trash closes it.
  const dialog = useExpandableDialog();
  const isClient = useIsClient();
  const online = useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );

  const [title, setTitle] = useState(note?.title ?? (journal ? journalTitle(journal.date) : ""));
  const [emoji, setEmoji] = useState<string | null>(note?.emoji ?? null);
  const [project, setProject] = useState<ProjectRef | null>(
    note?.project ?? start?.project ?? null,
  );
  const [tags, setTags] = useState<TagDTO[]>(note?.tags ?? []);
  const [archived, setArchived] = useState(note?.archived ?? false);
  const [tasks, setTasks] = useState<LinkedTaskDTO[]>(note?.tasks ?? []);
  const [seed, setSeed] = useState<{ key: number; doc: TiptapDoc | null }>({
    key: 0,
    doc: note?.contentJson ?? journal?.startDoc ?? null,
  });
  const [draftDismissed, setDraftDismissed] = useState(false);
  // Sub-notes: the ones whose block is not in the text are listed at the end (feature 07 §3).
  const [children, setChildren] = useState<NoteChildDTO[]>(note?.children ?? []);
  const [seenChildren, setSeenChildren] = useState(note?.children);
  if (seenChildren !== note?.children) {
    setSeenChildren(note?.children);
    setChildren(note?.children ?? []);
  }
  const [placedKey, setPlacedKey] = useState(() =>
    collectNoteRefs(note?.contentJson).blocks.join(","),
  );
  // Comments (V3 feature 06): the threads on this note, the panel, and the block a new thread is about.
  const commentsOn = Boolean(note) && !journal;
  const threads = useThreads("NOTE", note?.id ?? "", commentsOn);
  const [commentsOpen, setCommentsOpen] = useState(Boolean(focusCommentId));
  const [commentAnchor, setCommentAnchor] = useState<{ blockId: string; quote: string } | null>(
    null,
  );
  const [blockKey, setBlockKey] = useState(() => blockIdsInJson(note?.contentJson).join(","));
  const presentBlockIds = useMemo(
    () => (commentsOn ? new Set(blockKey ? blockKey.split(",") : []) : null),
    [commentsOn, blockKey],
  );
  const openThreadCount = threads.data?.threads.filter((t) => t.status === "OPEN").length ?? 0;
  const [moveOpen, setMoveOpen] = useState(false);
  const [askTopLevel, setAskTopLevel] = useState(false);
  const liveTitle = useRef(note?.title ?? (journal ? journalTitle(journal.date) : ""));
  const liveEmoji = useRef<string | null>(note?.emoji ?? null);
  const [projectOpen, setProjectOpen] = useState(false);
  const [extractOpen, setExtractOpen] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);

  const ordinary = useNoteSync({
    initial: note
      ? { id: note.id, version: note.version, title: note.title, doc: note.contentJson }
      : null,
    create: { projectId: project?.id ?? null, linkTaskId: start?.linkTaskId ?? null },
    newTitle: journal ? journalTitle(journal.date) : undefined,
    newDoc: !note ? (journal?.startDoc ?? undefined) : undefined,
    journal: journal
      ? {
          onExists: (id, doc, typedTitle) => {
            // The day already has an entry: what was typed waits there as a draft, offered by "Recover".
            if (doc)
              writeDraft(id, { doc, title: typedTitle, savedAt: Date.now(), baseVersion: 1 });
            toast("Today already has an entry. Opening it.");
            router.replace(`/journal/${id}`);
          },
        }
      : undefined,
    onCreated: (id) => {
      if (journal) {
        window.history.replaceState(window.history.state, "", `/journal/${id}`);
        // The sidebar's Journal list learns about it now; the Notes tree does not (entries are not in it).
        emitNoteEvent({ type: "journal", entry: { id, date: journal.date, firstLine: "" } });
        if (liveEmoji.current) void updateNoteMeta({ id, emoji: liveEmoji.current });
        return;
      }
      window.history.replaceState(window.history.state, "", `/notes/${id}`);
      // The sidebar tree learns about it now; there is no refresh while the editor keeps running.
      emitNoteEvent({
        type: "created",
        note: {
          id,
          parentId: null,
          title: liveTitle.current,
          emoji: liveEmoji.current,
          sortOrder: -1e15,
          depth: 1,
        },
      });
    },
  });
  // Live editing (V3 feature 05): while the note is live the shared document is the truth, title and emoji included,
  // and the ordinary save path stays idle. `sync` is whichever applies; every caller below uses it unchanged.
  const live = useLiveNote({
    noteId: note?.id ?? null,
    enabled: Boolean(collab?.enabled && note),
    user: collab?.user ?? { id: "", name: "" },
  });
  const held = live.checking || live.phase !== "off";
  const noEdit = readOnly || (held && (live.role === "read" || live.phase === "denied"));
  const liveMeta = live.meta;
  const liveSync = useMemo<NoteSync>(
    () => ({
      state: { phase: "idle" },
      noteId: note?.id ?? null,
      onDocChange: () => {},
      onTitleChange: (next) => liveMeta?.set("title", next),
      onEmojiChange: (next) => liveMeta?.set("emoji", next),
      flush: async () => {},
      loadLatest: async () => null,
      keepMine: () => {},
      ensureCreated: async () => note?.id ?? null,
    }),
    [liveMeta, note?.id],
  );
  const sync = held ? liveSync : ordinary;
  const noteId = sync.noteId;

  // Open threads per block, for the markers: redraw them when the list changes.
  useEffect(() => {
    const counts: Record<string, number> = {};
    for (const t of threads.data?.threads ?? []) {
      if (t.status === "OPEN" && t.anchorBlockId)
        counts[t.anchorBlockId] =
          (counts[t.anchorBlockId] ?? 0) + t.comments.filter((c) => !c.deleted).length;
    }
    commentCounts.current = counts;
    const editor = editorRef.current;
    if (editor && !editor.isDestroyed) refreshBlockComments(editor);
  }, [threads.data]);

  function jumpToBlock(blockId: string) {
    const el = document.querySelector<HTMLElement>(`[data-blockid="${CSS.escape(blockId)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    el.classList.add("comment-highlight");
    window.setTimeout(() => el.classList.remove("comment-highlight"), 2000);
  }

  function startComment(info: { blockId: string; quote: string } | null) {
    if (!commentsOn) return;
    setCommentsOpen(true);
    if (!info) {
      toast(
        "That text can't be commented on yet. Comment on the whole note, or ask the owner to open the note once.",
      );
      return;
    }
    setCommentAnchor(info);
  }

  function openCommentsFor(blockId: string) {
    setCommentsOpen(true);
    const thread = threads.data?.threads.find(
      (t) => t.anchorBlockId === blockId && t.status === "OPEN",
    );
    window.setTimeout(() => {
      if (thread)
        document.getElementById(`thread-${thread.id}`)?.scrollIntoView({ block: "nearest" });
      jumpToBlock(blockId);
    }, 60);
  }

  // A link to a comment: once the threads are in, scroll the text to the block it is about.
  const focusDone = useRef(false);
  useEffect(() => {
    if (!focusCommentId || focusDone.current || !threads.data) return;
    const thread = threads.data.threads.find((t) =>
      t.comments.some((c) => c.id === focusCommentId),
    );
    if (!thread) return;
    focusDone.current = true;
    if (thread.anchorBlockId) window.setTimeout(() => jumpToBlock(thread.anchorBlockId!), 300);
  });

  // The refs the extension reads are set after the handlers exist.
  useEffect(() => {
    commentActions.current = { open: openCommentsFor, start: startComment };
  });

  /** A thread points at a block id: make sure the saved note has it before the thread is made. */
  async function saveBeforeComment() {
    const editor = editorRef.current;
    if (!editor || held) return;
    sync.onDocChange(JSON.parse(JSON.stringify(editor.getJSON())));
    await sync.flush();
  }
  const ensureOwner = sync.ensureCreated;

  // While the connection is down, edits wait in memory: closing the tab would lose them, so the browser asks first.
  const unsent = live.phase === "reconnecting";
  useEffect(() => {
    if (!unsent) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsent]);

  // A rename or a new emoji from another person arrives through the shared document.
  useEffect(() => {
    if (!liveMeta) return;
    const apply = () => {
      const t = liveMeta.get("title");
      const e = liveMeta.get("emoji");
      if (typeof t === "string") {
        setTitle(t);
        liveTitle.current = t;
        if (note) emitNoteEvent({ type: "title", id: note.id, title: t });
      }
      setEmoji(typeof e === "string" ? e : null);
      liveEmoji.current = typeof e === "string" ? e : null;
    };
    liveMeta.observe(apply);
    return () => liveMeta.unobserve(apply);
  }, [liveMeta, note]);

  // Sub-notes made, renamed, moved, archived or trashed (here or in another tab) keep the list at
  // the end of the note current.
  useEffect(() => {
    if (!noteId) return;
    return onNoteEvent((event) => {
      if (event.type === "created" && event.note.parentId === noteId) {
        setChildren((list) =>
          list.some((c) => c.id === event.note.id)
            ? list
            : [
                {
                  id: event.note.id,
                  title: event.note.title,
                  emoji: event.note.emoji,
                  archived: false,
                },
                ...list,
              ],
        );
      } else if (event.type === "title") {
        setChildren((list) =>
          list.map((c) => (c.id === event.id ? { ...c, title: event.title } : c)),
        );
      } else if (event.type === "emoji") {
        setChildren((list) =>
          list.map((c) => (c.id === event.id ? { ...c, emoji: event.emoji } : c)),
        );
      } else if (event.type === "structure") {
        void loadNoteChildren({ id: noteId }).then((result) => {
          if (result.ok) setChildren(result.data);
        });
      }
    });
  }, [noteId]);
  const placed = useMemo(() => new Set(placedKey ? placedKey.split(",") : []), [placedKey]);
  const unplaced = children.filter((c) => !placed.has(c.id));

  // AI (feature 05): summarize streams into a panel above the note; extract tasks is a preview.
  const { aiEnabled, memorySuggestions } = useWorkspace();
  const summary = useAIStream("/api/ai/summarize-note");
  const extract = useAICall<{ items: PreviewTask[] }>("/api/ai/action-items");
  // The latest document, kept for "Insert into note" (read in a click handler, never in render).
  const liveDoc = useRef<TiptapDoc | null>(note?.contentJson ?? journal?.startDoc ?? null);

  // Generate with AI (feature 08): the panel streams a draft; this component applies it with editor
  // transactions (one undo) or creates a new note from it. The editor instance is kept in a ref and
  // read only inside handlers.
  const [generateOpen, setGenerateOpen] = useState(Boolean(start?.ai) && aiEnabled);
  const [hasText, setHasText] = useState(!isEmptyDoc(note?.contentJson ?? { type: "doc" }));
  const editorRef = useRef<Editor | null>(null);

  // The margin markers and the ways to start a comment live in one editor extension; it reads its numbers and callbacks
  // through refs, so the editor is created once.
  const commentCounts = useRef<Record<string, number>>({});
  const commentActions = useRef<{
    open: (blockId: string) => void;
    start: (info: { blockId: string; quote: string } | null) => void;
  }>({ open: () => {}, start: () => {} });
  const commentsExtension = useMemo(
    () =>
      BlockComments.configure({
        getCounts: () => commentCounts.current,
        onOpen: (blockId) => commentActions.current.open(blockId),
        onStart: (info) => commentActions.current.start(info),
      }),
    [],
  );
  const generateFocus = useRef(false);

  async function startAi(kind: "summary" | "extract") {
    if (!noteId) return;
    // The server reads the saved note, so make sure it has the latest text first.
    await sync.flush();
    if (kind === "summary") summary.run({ noteId });
    else {
      extract.run({ noteId });
      setExtractOpen(true);
    }
  }

  async function applyGenerated(result: GenerateResult): Promise<ApplyResult> {
    if (!noteId) {
      const created = await createNote({
        title: result.title ?? undefined,
        contentJson: result.doc,
        projectId: project?.id ?? null,
        linkTaskId: start?.linkTaskId ?? null,
      });
      if (!created.ok)
        return { ok: false, reason: "Couldn’t create the note. Nothing was changed." };
      router.replace(`/notes/${created.data.id}`);
      return { ok: true };
    }
    const editor = editorRef.current;
    if (!editor) return { ok: false, reason: "The note changed. Regenerate or copy the text." };
    const applied =
      result.placement === "replace"
        ? replaceAll(editor, result.doc)
        : result.placement === "cursor"
          ? insertDocAtCursor(editor, result.doc)
          : appendDoc(editor, result.doc);
    if (!applied.ok) return applied;
    if (result.title) {
      setTitle(result.title);
      sync.onTitleChange(result.title);
    }
    void sync.flush();
    if (result.placement === "replace") {
      toast("Note replaced.", {
        duration: 8000,
        action: {
          label: "Undo",
          onClick: () => {
            editorRef.current?.chain().focus().undo().run();
            void sync.flush();
          },
        },
      });
    }
    return applied;
  }

  function insertSummaryIntoNote() {
    if (summary.state.status !== "complete") return;
    const next = insertSummary(liveDoc.current, parseSummary(summary.state.data.text));
    liveDoc.current = next;
    reseed(next);
    sync.onDocChange(next);
    summary.reset();
  }

  async function createExtractedTasks(chosen: { title: string; dueDate: string | null }[]) {
    if (!noteId) return "Save the note first.";
    const result = await createTasksBatch({ items: chosen, linkNoteId: noteId });
    if (!result.ok) return result.error.message;
    setTasks((list) => [
      ...result.data.map((t) => ({
        id: t.id,
        title: t.title,
        emoji: t.emoji,
        isDone: false,
        dueDate: t.dueDate,
      })),
      ...list,
    ]);
    setExtractOpen(false);
    extract.reset();
    toast(`Created ${chosen.length} ${chosen.length === 1 ? "task" : "tasks"} and linked them.`);
    return null;
  }

  // A local draft newer than the saved note (after a failed save or a closed tab) can be recovered.
  const draft = useMemo(() => {
    if (!isClient || !note) return null;
    const saved = readDraft(note.id);
    if (!saved || saved.savedAt <= Date.parse(note.updatedAt)) return null;
    return JSON.stringify(saved.doc) === JSON.stringify(note.contentJson) &&
      saved.title === note.title
      ? null
      : saved;
  }, [isClient, note]);

  function reseed(doc: TiptapDoc | null) {
    liveDoc.current = doc;
    setSeed((s) => ({ key: s.key + 1, doc }));
  }

  async function loadLatest() {
    const latest = await sync.loadLatest();
    if (!latest) {
      toast.error("Couldn't load the latest version. Try again.");
      return;
    }
    setTitle(latest.title);
    setEmoji(latest.emoji);
    reseed(latest.contentJson);
  }

  function recoverDraft() {
    if (!draft) return;
    setTitle(draft.title);
    reseed(draft.doc);
    sync.onTitleChange(draft.title);
    sync.onDocChange(draft.doc);
    setDraftDismissed(true);
  }

  function discardDraft() {
    if (note) clearDraft(note.id);
    setDraftDismissed(true);
  }

  async function changeEmoji(next: string | null) {
    setEmoji(next);
    liveEmoji.current = next;
    sync.onEmojiChange(next);
    // Live: the emoji goes through the shared document (`onEmojiChange` above), not an ordinary save.
    if (noteId && held) emitNoteEvent({ type: "emoji", id: noteId, emoji: next });
    else if (noteId) {
      const result = await updateNoteMeta({ id: noteId, emoji: next });
      if (!result.ok) toast.error("Couldn't change the emoji. Try again.");
      else emitNoteEvent({ type: "emoji", id: noteId, emoji: next });
    }
  }

  async function changeProject(projectId: string | null) {
    if (!noteId) return;
    const result = await assignToProject({ itemType: "note", itemId: noteId, projectId });
    if (!result.ok) {
      toast.error("Couldn't change the project. Try again.");
      return;
    }
    setProject(result.data.project);
  }

  async function toggleArchive(next: boolean, asTopLevel = false) {
    await sync.flush();
    if (!noteId) return;
    const result = await archiveNote({ id: noteId, archived: next, asTopLevel });
    if (!result.ok) {
      // A sub-note whose parent is still archived asks first (feature 07 §3).
      if (result.error.fieldErrors?.parent === "top-level") setAskTopLevel(true);
      else toast.error("Couldn't update that note. Try again.");
      return;
    }
    setArchived(next);
    emitNoteEvent({ type: "structure" });
    const along = result.data.subNotes > 0 ? ` with ${subNotesWord(result.data.subNotes)}` : "";
    toast(next ? `Note archived${along}.` : `Note unarchived${along}.`, {
      duration: 5000,
      action: {
        label: "Undo",
        onClick: async () => {
          const undo = await archiveNote({ id: noteId, archived: !next, asTopLevel });
          if (undo.ok) {
            setArchived(!next);
            emitNoteEvent({ type: "structure" });
          } else toast.error("Couldn't undo that. Try again.");
        },
      },
    });
  }

  /** Where to go once the note is gone: back to the page under the dialog, or to the list. */
  function leave() {
    if (dialog) dialog.close();
    else router.push(journal ? "/journal" : "/notes");
  }

  async function trash() {
    await sync.flush();
    if (!noteId) {
      leave();
      return;
    }
    const result = await deleteNote({ id: noteId });
    if (!result.ok) {
      toast.error("Couldn't move that to Trash. Try again.");
      return;
    }
    emitNoteEvent({ type: "structure" });
    leave();
    const along =
      result.data.subNotes > 0 ? ` ${subNotesWord(result.data.subNotes)} went with it.` : "";
    toast(`Moved to Trash.${along}`, {
      duration: 5000,
      action: {
        label: "Undo",
        onClick: async () => {
          const undo = await restoreNote({ id: noteId });
          if (!undo.ok)
            toast.error(
              undo.error.code === "CONFLICT"
                ? undo.error.message
                : "Couldn't restore that. Try Trash.",
            );
          else {
            emitNoteEvent({ type: "structure" });
            router.refresh();
          }
        },
      },
    });
  }

  // "New sub-note" in the note menu: makes it, puts its block at the end of the text, and offers to
  // open it. (From the editor's `/` menu the block goes at the cursor instead.)
  async function addSubNote() {
    const made = await makeSubNote({
      surface: "note",
      ownerId: noteId,
      offline: !online,
      filesEnabled: false,
      ensureOwner,
    });
    if (!made) return;
    const editor = editorRef.current;
    editor
      ?.chain()
      .focus("end")
      .insertContent({ type: "subNote", attrs: { noteId: made.id } })
      .run();
    toast("Sub-note created.", {
      duration: 6000,
      action: { label: "Open", onClick: () => router.push(`/notes/${made.id}`) },
    });
  }

  // "Add to entry" in the Done section: the list goes to the end of the text as one undo step, and the entry saves it
  // like any edit. It writes nothing to the server by itself.
  function addDoneToEntry(): boolean {
    const doc = journal ? doneDocument(journal.done.items) : null;
    const editor = editorRef.current;
    if (!doc || !editor) return false;
    const applied = appendDoc(editor, doc);
    if (!applied.ok) {
      toast.error(applied.reason);
      return false;
    }
    return true;
  }

  // A menu item opens a picker only once the menu has finished closing; otherwise the menu hands
  // focus back to its button and the picker, seeing focus leave, closes straight away.
  const afterMenu = useRef<(() => void) | null>(null);
  const needsNote = "Available once you start writing";

  // Copy note / Copy as Markdown (V2 feature 02): the whole note, through the same serialisers as a
  // selection. The command menu asks for it with an event.
  async function copyNote(kind: CopyKind) {
    const editor = editorRef.current;
    if (!editor) return;
    const flavours = copyFlavours(editor.getJSON() as TiptapDoc, title, clientNoteRefs());
    if (await copyToClipboard(flavours, kind)) toast("Copied");
    else toast.error("Couldn't copy. Select the text and copy it instead.");
  }
  // Download as Markdown / Export as PDF. The file is made in the browser from the document on screen; the PDF is the
  // note's print page, opened after the latest edit is saved so the two agree.
  // "Suggest memories" (V3 feature 10 §4): one AI action on a note the person owns. The suggestions wait on the Memory page.
  async function suggestMemories() {
    await saveBeforeComment();
    if (!noteId) {
      toast.error("Start writing first, then suggest memories.");
      return;
    }
    const result = await callAI<{ created: number }>("/api/ai/suggest-memories", { noteId });
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    const n = result.data.created;
    toast(
      n === 0
        ? "Nothing new to suggest from this note."
        : `${n} ${n === 1 ? "suggestion" : "suggestions"} waiting in Settings → Memory.`,
      {
        action:
          n > 0 ? { label: "Review", onClick: () => router.push("/settings/memory") } : undefined,
      },
    );
  }
  async function exportNote(kind: "markdown" | "pdf") {
    const editor = editorRef.current;
    if (!editor) return;
    if (kind === "markdown") {
      const file = markdownFile(title, editor.getJSON() as TiptapDoc, clientNoteRefs());
      if (downloadTextFile(file)) toast("Downloaded");
      else toast.error("Couldn't download the file.");
      return;
    }
    // Opened inside the click so a pop-up blocker allows it; pointed at the page once the save is done.
    const tab = window.open("", "_blank");
    await saveBeforeComment();
    const id = noteId;
    if (!id) {
      tab?.close();
      toast.error("Start writing first, then export.");
      return;
    }
    const url = printPathFor(id);
    if (tab) tab.location.href = url;
    else if (!window.open(url, "_blank"))
      toast.error("Allow pop-ups for this site to export as PDF.");
  }
  // Context commands (V3 feature 11): what the command menu may offer on this note. Left out when the person can't do it
  // here (a viewer's read-only note offers copy and export, not Archive); the server checks each one again.
  usePageCommands({
    "copy-note": () => void copyNote("note"),
    "copy-note-markdown": () => void copyNote("markdown"),
    "download-note-markdown": () => void exportNote("markdown"),
    "export-note-pdf": noteId ? () => void exportNote("pdf") : undefined,
    "copy-link": noteId
      ? () => {
          void navigator.clipboard
            .writeText(`${window.location.origin}${window.location.pathname}`)
            .then(
              () => toast("Address copied."),
              () => toast.error("Couldn't copy the address."),
            );
        }
      : undefined,
    comments: commentsOn ? () => setCommentsOpen(true) : undefined,
    archive: noteId && !readOnly ? () => void toggleArchive(!archived) : undefined,
    summarize: aiEnabled && noteId ? () => void startAi("summary") : undefined,
  });

  const titleField = (
    <div className="mb-4 flex items-start gap-1">
      <span id="note-emoji">
        <EmojiButton
          value={emoji}
          label="Note emoji"
          onChange={(e) => void changeEmoji(e)}
          className="mt-1 -ml-2 md:mt-2"
        />
      </span>
      <textarea
        rows={1}
        value={title}
        placeholder="Untitled"
        aria-label="Note title"
        maxLength={300}
        readOnly={noEdit}
        // A new note, or a note just made and still blank (a sub-note), opens ready for its title.
        autoFocus={
          (!note && !start?.ai) || (Boolean(note) && !note?.title && isEmptyDoc(note!.contentJson))
        }
        onChange={(e) => {
          setTitle(e.target.value);
          liveTitle.current = e.target.value;
          sync.onTitleChange(e.target.value);
          if (noteId) emitNoteEvent({ type: "title", id: noteId, title: e.target.value });
        }}
        onBlur={() => void sync.flush()}
        onPaste={pasteSingleLine}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            document.querySelector<HTMLElement>(".rich-text-document .ProseMirror")?.focus();
          }
        }}
        className="field-sizing-content min-w-0 flex-1 resize-none bg-transparent type-headline-lg text-foreground outline-none placeholder:text-muted-foreground md:type-display"
      />
    </div>
  );

  const Frame = dialog ? DialogFrame : PageContainer;

  return (
    <Frame className="pb-28 md:pb-16">
      <header
        className={cn(
          "mb-4 flex items-center gap-2",
          // The dialog scrolls under its header, so Close and Expand stay in reach.
          dialog && "sticky top-0 z-10 -mx-4 bg-overlay px-4 pt-3 pb-2 md:-mx-8 md:px-8",
        )}
      >
        {dialog ? null : (
          <Link
            href={
              journal
                ? "/journal"
                : project && !note
                  ? `/projects/${project.id}`
                  : note && note.breadcrumb.length > 0
                    ? `/notes/${note.breadcrumb[note.breadcrumb.length - 1]!.id}`
                    : "/notes"
            }
            aria-label={
              journal
                ? "Back to journal"
                : note && note.breadcrumb.length > 0
                  ? "Back to the parent note"
                  : "Back to notes"
            }
            className="-ml-2 inline-flex size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground md:size-8"
          >
            <ArrowLeft className="size-4" strokeWidth={1.5} aria-hidden />
          </Link>
        )}
        {journal ? (
          <nav
            aria-label="Breadcrumb"
            className="min-w-0 flex-1 truncate type-body-md text-muted-foreground max-md:hidden"
          >
            <Link href="/journal" className="hover:text-foreground">
              Journal
            </Link>
            <span aria-hidden> / </span>
            <span className="text-foreground">{title.trim() || journalTitle(journal.date)}</span>
          </nav>
        ) : (
          <NoteBreadcrumb
            ancestors={note?.breadcrumb ?? []}
            project={project}
            title={title}
            isNew={!note && !noteId}
          />
        )}
        <span className="flex-1 md:hidden" />
        {dialog || journal ? null : <NotesTreeSheet />}

        {held ? <LivePresence live={live} /> : <SaveState status={saveStatus(sync.state)} />}
        <LinkedTasks noteId={noteId} tasks={tasks} onChange={setTasks} canLink={!readOnly} />

        {commentsOn ? (
          <Button
            variant="ghost"
            aria-pressed={commentsOpen}
            onClick={() => setCommentsOpen((v) => !v)}
            aria-label={`Comments, ${openThreadCount} open`}
          >
            <MessageSquare strokeWidth={1.5} aria-hidden />
            {openThreadCount > 0 ? <span className="type-data-sm">{openThreadCount}</span> : null}
          </Button>
        ) : null}

        {isOwner && access?.shareable && note ? (
          <ShareButton
            type="NOTE"
            id={note.id}
            name={title.trim() || "Untitled"}
            ownerName={access.ownerName}
            path={`/notes/${note.id}`}
          />
        ) : null}

        {isOwner ? (
          <div className="relative">
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label="More actions"
                className="inline-flex size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground md:size-8"
              >
                <Ellipsis className="size-4" strokeWidth={1.5} aria-hidden />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="min-w-60"
                onCloseAutoFocus={(event) => {
                  const next = afterMenu.current;
                  afterMenu.current = null;
                  if (!next) return;
                  event.preventDefault();
                  next();
                }}
              >
                {noteId ? (
                  <AskAboutMenuItem
                    type="note"
                    id={noteId}
                    onBefore={() => {
                      afterMenu.current = null;
                    }}
                  />
                ) : null}
                <DropdownMenuItem
                  disabled={!noteId}
                  title={noteId ? undefined : needsNote}
                  onSelect={() => {
                    afterMenu.current = () => setProjectOpen(true);
                  }}
                >
                  <Folder strokeWidth={1.5} aria-hidden /> Project
                  <span className="ml-auto max-w-28 truncate type-body-sm text-muted-foreground">
                    {project?.name ?? "None"}
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!noteId}
                  title={noteId ? undefined : needsNote}
                  onSelect={() => {
                    afterMenu.current = () => setTagsOpen(true);
                  }}
                >
                  <Tag strokeWidth={1.5} aria-hidden /> Tags
                  <span className="ml-auto max-w-28 truncate type-body-sm text-muted-foreground">
                    {tags.length > 0 ? tags.map((t) => t.name).join(", ") : "None"}
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    afterMenu.current = () =>
                      document.querySelector<HTMLElement>("#note-emoji button")?.click();
                  }}
                >
                  <SmilePlus strokeWidth={1.5} aria-hidden /> Emoji
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {journal ? null : (
                  <>
                    <DropdownMenuItem
                      disabled={!noteId}
                      title={noteId ? undefined : needsNote}
                      onSelect={() => {
                        afterMenu.current = () => void addSubNote();
                      }}
                    >
                      <FilePlus2 strokeWidth={1.5} aria-hidden /> New sub-note
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!noteId}
                      title={noteId ? undefined : needsNote}
                      onSelect={() => {
                        afterMenu.current = () => setMoveOpen(true);
                      }}
                    >
                      <FolderInput strokeWidth={1.5} aria-hidden /> Move to…
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuItem onSelect={() => void copyNote("note")}>
                  <Copy strokeWidth={1.5} aria-hidden /> Copy note
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void copyNote("markdown")}>
                  <Copy strokeWidth={1.5} aria-hidden /> Copy as Markdown
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void exportNote("markdown")}>
                  <Download strokeWidth={1.5} aria-hidden /> Download as Markdown
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!noteId}
                  title={noteId ? undefined : needsNote}
                  onSelect={() => void exportNote("pdf")}
                >
                  <FileText strokeWidth={1.5} aria-hidden /> Export as PDF
                </DropdownMenuItem>
                {aiEnabled ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      disabled={Boolean(journal) && !noteId}
                      title={journal && !noteId ? needsNote : undefined}
                      onSelect={() => {
                        afterMenu.current = () => {
                          generateFocus.current = true;
                          setGenerateOpen(true);
                        };
                      }}
                    >
                      Generate with AI
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!noteId}
                      title={noteId ? undefined : needsNote}
                      onSelect={() => {
                        afterMenu.current = () => void startAi("summary");
                      }}
                    >
                      Summarize
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={!noteId}
                      title={noteId ? undefined : needsNote}
                      onSelect={() => {
                        afterMenu.current = () => void startAi("extract");
                      }}
                    >
                      Extract tasks
                    </DropdownMenuItem>
                    {memorySuggestions && isOwner ? (
                      <DropdownMenuItem
                        disabled={!noteId}
                        title={noteId ? undefined : needsNote}
                        onSelect={() => {
                          afterMenu.current = () => void suggestMemories();
                        }}
                      >
                        Suggest memories
                      </DropdownMenuItem>
                    ) : null}
                  </>
                ) : null}
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={!noteId} onSelect={() => void toggleArchive(!archived)}>
                  <Archive strokeWidth={1.5} aria-hidden /> {archived ? "Unarchive" : "Archive"}
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="text-destructive data-[highlighted]:text-destructive"
                  onSelect={() => void trash()}
                >
                  <Trash2 strokeWidth={1.5} aria-hidden /> Move to Trash
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Where the pickers open from when chosen in the menu. */}
            <ProjectPicker
              value={project}
              onChange={changeProject}
              open={projectOpen}
              onOpenChange={setProjectOpen}
              align="end"
            >
              <span aria-hidden className="absolute right-0 bottom-0 size-0" />
            </ProjectPicker>
            <TagPicker
              selected={tags}
              open={tagsOpen}
              onOpenChange={setTagsOpen}
              align="end"
              onChange={async (tagIds) => {
                if (!noteId) return null;
                const result = await setNoteTags({ id: noteId, tagIds });
                if (!result.ok) return null;
                setTags(result.data);
                return result.data;
              }}
            >
              <span aria-hidden className="absolute right-0 bottom-0 size-0" />
            </TagPicker>
          </div>
        ) : null}
        <ExpandableDialogActions className="-mr-2" />
      </header>

      {aiEnabled && generateOpen ? (
        <GeneratePanel
          target={noteId ? { kind: "note", id: noteId } : { kind: "new" }}
          hasContext={hasText || title.trim() !== ""}
          title={!noteId || !title.trim() || title.trim() === "Untitled" ? "on" : "off"}
          variant="document"
          autoFocus={generateFocus.current || Boolean(start?.ai)}
          beforeGenerate={sync.flush}
          onApply={applyGenerated}
          onClose={() => setGenerateOpen(false)}
        />
      ) : null}

      {aiEnabled ? (
        <SummaryPanel
          state={summary.state}
          onRetry={summary.retry}
          onDismiss={summary.reset}
          onInsert={insertSummaryIntoNote}
        />
      ) : null}

      {sync.state.phase === "conflict" ? (
        <Banner
          tone="warning"
          actions={
            <>
              <Button variant="secondary" onClick={() => void loadLatest()}>
                Load latest
              </Button>
              <Button variant="secondary" onClick={() => sync.keepMine()}>
                Keep mine
              </Button>
            </>
          }
        >
          This note changed in another window.
        </Banner>
      ) : null}
      {draft && !draftDismissed ? (
        <Banner
          tone="info"
          actions={
            <>
              <Button variant="secondary" onClick={recoverDraft}>
                Recover
              </Button>
              <Button variant="secondary" onClick={discardDraft}>
                Discard
              </Button>
            </>
          }
        >
          Recover unsaved changes? We found edits on this device that are newer than the saved note.
        </Banner>
      ) : null}
      {!online ? (
        <Banner tone="info">
          You are offline. Your changes are kept on this device and will save when you reconnect.
        </Banner>
      ) : null}
      {archived ? (
        <Banner
          tone="info"
          actions={
            <Button variant="secondary" onClick={() => void toggleArchive(false)}>
              Unarchive
            </Button>
          }
        >
          This note is archived.
        </Banner>
      ) : null}

      {live.checking || live.phase === "connecting" ? (
        <div
          role="status"
          aria-busy="true"
          aria-label="Opening the shared note"
          className="animate-pulse"
        >
          <div className="mb-4 h-10 w-2/3 rounded-md bg-secondary" />
          <div className="h-24 rounded-md bg-secondary" />
        </div>
      ) : (
        <RichTextEditor
          key={held ? "live" : seed.key}
          initialContent={held ? null : seed.doc}
          collab={held && live.extensions ? { extensions: live.extensions } : undefined}
          extraExtensions={commentsOn ? [commentsExtension] : undefined}
          variant="document"
          writingHelp={aiEnabled}
          surface="note"
          subNotes={!journal}
          ownerId={noteId}
          ensureOwner={ensureOwner}
          label="Note content"
          readOnly={noEdit}
          placeholder={
            journal
              ? "Write about your day. The entry is created when you type."
              : "Start writing. The note is created when you type."
          }
          onChange={(doc) => {
            liveDoc.current = doc;
            setHasText(!isEmptyDoc(doc));
            setPlacedKey(collectNoteRefs(doc).blocks.join(","));
            setBlockKey(blockIdsInJson(doc).join(","));
            sync.onDocChange(doc);
          }}
          onEditorReady={(editor) => {
            editorRef.current = editor;
          }}
          onEditorDestroy={() => {
            editorRef.current = null;
          }}
          onBlur={() => void sync.flush()}
          beforeContent={
            <>
              {titleField}
              {access && (access.role !== "OWNER" || access.sharedWithOthers) ? (
                <SharedBadge access={access} className="-mt-2 mb-4" />
              ) : null}
              {journal && title.trim() !== journalTitle(journal.date) ? (
                <p className="-mt-2 mb-4 type-body-md text-muted-foreground">
                  {journalTitle(journal.date)}
                </p>
              ) : null}
              {noteId ? <BacklinksPanel noteId={noteId} initial={backlinks} /> : null}
            </>
          }
        />
      )}

      {journal ? (
        <DoneOnThisDay done={journal.done} timeZone={journal.timeZone} onAdd={addDoneToEntry} />
      ) : null}
      <SubNotesSection notes={unplaced} />
      <AttachmentsSection ownerType="NOTE" ownerId={noteId} />
      {noteId ? <RelatedPanel type="note" id={noteId} /> : null}

      {aiEnabled && !noteId && !generateOpen && !journal ? (
        <p className="mt-2">
          <Button
            variant="secondary"
            onClick={() => {
              generateFocus.current = true;
              setGenerateOpen(true);
            }}
          >
            <Sparkles strokeWidth={1.5} aria-hidden />
            Write with AI
          </Button>
        </p>
      ) : null}

      {aiEnabled ? (
        <TasksPreviewDialog
          open={extractOpen}
          onOpenChange={(open) => {
            setExtractOpen(open);
            if (!open) extract.reset();
          }}
          title="Tasks found in this note"
          intro="Created tasks are linked to this note."
          progress="Reading your note…"
          state={extract.state}
          onRetry={extract.retry}
          confirmLabel={(n) => `Create ${n} ${n === 1 ? "task" : "tasks"} and link`}
          failureText="Couldn’t find tasks in this note. Nothing was changed."
          emptyText="No tasks found in this note."
          onConfirm={createExtractedTasks}
        />
      ) : null}
      {commentsOn && note ? (
        <NoteCommentsPanel
          open={commentsOpen}
          onOpenChange={setCommentsOpen}
          noteId={note.id}
          controller={threads}
          anchor={commentAnchor}
          onAnchorDone={() => setCommentAnchor(null)}
          beforeCreate={saveBeforeComment}
          presentBlockIds={presentBlockIds}
          onJump={jumpToBlock}
          focusCommentId={focusCommentId}
          onStartFromSelection={() => {
            const editor = editorRef.current;
            startComment(editor ? blockOfSelection(editor) : null);
          }}
        />
      ) : null}
      <MoveNoteDialog
        note={noteId ? { id: noteId, title } : null}
        open={moveOpen}
        onOpenChange={setMoveOpen}
      />
      <ConfirmDialog
        open={askTopLevel}
        onOpenChange={setAskTopLevel}
        title="Unarchive as a top-level note?"
        description="The note it sat inside is still archived, so this note can't go back inside it. It will come back as a top-level note."
        confirmLabel="Unarchive as top-level"
        onConfirm={async () => {
          setAskTopLevel(false);
          await toggleArchive(false, true);
        }}
      />
    </Frame>
  );
}

/** The note's column inside the peek dialog: the editor's reading width, with the page's side padding. */
function DialogFrame({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <div className={cn("mx-auto w-full max-w-editor px-4 md:px-8", className)}>{children}</div>
  );
}
