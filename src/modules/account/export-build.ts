import "server-only";
import { and, asc, eq, isNull } from "drizzle-orm";
import { strToU8, zipSync, type Zippable } from "fflate";
import { db } from "@/db/client";
import {
  agentRuns,
  attachments,
  automations,
  canvases,
  comments,
  commentThreads,
  devices,
  inboxItems,
  noteLinks,
  notes,
  noteTags,
  projects,
  tags,
  tasks,
  taskTags,
  templates,
  todos,
  user,
  userPreferences,
  weeklyReviews,
} from "@/db/schema";
import { frontMatter, planFiles, safeName, uniquePath } from "@/lib/account/pure";
import { serializeMarkdown } from "@/lib/editor/clipboard/serialize-markdown";
import type { TiptapNode } from "@/lib/editor/types";
import type { StorageService } from "@/lib/storage/types";
import { exportMemories } from "@/modules/memory/service";

// What goes into an export (V3 feature 12 §6). Every query is limited to rows the person owns (or, for comments, wrote):
// nothing of another person's, not even what is shared with them. No session tokens, password hashes or provider tokens.

type Owned = { userId?: unknown; ownerId?: unknown };

// The owner's id is the person themselves; leaving it out keeps the files readable.
function strip<T extends Owned>(rows: T[]): Omit<T, "userId" | "ownerId">[] {
  return rows.map((row) => {
    const rest = { ...row };
    delete rest.userId;
    delete rest.ownerId;
    return rest;
  });
}

const json = (value: unknown) => strToU8(`${JSON.stringify(value, null, 2)}\n`);

export type ExportResult = { zip: Uint8Array; files: number; skipped: number };

export async function buildExport(
  userId: string,
  storage: StorageService | null,
  now: Date = new Date(),
): Promise<ExportResult> {
  const out: Zippable = {};
  const taken = new Set<string>();
  const add = (path: string, data: Uint8Array, level: 0 | 6 = 6) => {
    out[uniquePath(path, taken)] = [data, { level }];
  };

  const [noteRows, tagRows, noteTagRows, linkRows, projectRows] = await Promise.all([
    db.select().from(notes).where(eq(notes.userId, userId)).orderBy(asc(notes.createdAt)),
    db.select().from(tags).where(eq(tags.userId, userId)),
    db.select().from(noteTags).where(eq(noteTags.userId, userId)),
    db.select().from(noteLinks).where(eq(noteLinks.userId, userId)),
    db.select().from(projects).where(eq(projects.userId, userId)),
  ]);
  const tagName = new Map(tagRows.map((t) => [t.id, t.name]));
  const projectName = new Map(projectRows.map((p) => [p.id, p.name]));
  const noteTitle = new Map(noteRows.map((n) => [n.id, n.title]));

  for (const note of noteRows) {
    const head = frontMatter({
      id: note.id,
      created: note.createdAt.toISOString(),
      updated: note.updatedAt.toISOString(),
      project: note.projectId ? (projectName.get(note.projectId) ?? null) : null,
      tags: noteTagRows.filter((r) => r.noteId === note.id).map((r) => tagName.get(r.tagId) ?? ""),
      links: linkRows
        .filter((l) => l.sourceType === "NOTE" && l.sourceId === note.id)
        .map((l) => noteTitle.get(l.targetNoteId) || l.targetNoteId),
      deleted: note.deletedAt?.toISOString(),
      archived: note.archivedAt?.toISOString(),
    });
    const body = serializeMarkdown((note.contentJson.content ?? []) as TiptapNode[]);
    const text = strToU8(`${head}# ${note.title || "Untitled"}\n\n${body}\n`);
    add(
      note.journalDate
        ? `journal/${note.journalDate}.md`
        : `notes/${safeName(note.title)}-${note.id}.md`,
      text,
    );
  }

  const [taskRows, todoRows, taskTagRows, canvasRows] = await Promise.all([
    db.select().from(tasks).where(eq(tasks.userId, userId)),
    db.select().from(todos).where(eq(todos.userId, userId)),
    db.select().from(taskTags).where(eq(taskTags.userId, userId)),
    db.select().from(canvases).where(eq(canvases.userId, userId)),
  ]);
  add(
    "tasks.json",
    json(
      strip(taskRows).map((t) => ({
        ...t,
        tags: taskTagRows.filter((r) => r.taskId === t.id).map((r) => tagName.get(r.tagId)),
      })),
    ),
  );
  add("todos.json", json(strip(todoRows)));
  add("projects.json", json(strip(projectRows)));
  add("tags.json", json(strip(tagRows)));

  for (const canvas of canvasRows) {
    const scene = canvas.sceneJson as { elements?: unknown[]; appState?: unknown; files?: unknown };
    add(
      `canvases/${safeName(canvas.title)}-${canvas.id}.excalidraw`,
      json({
        type: "excalidraw",
        version: 2,
        source: "dayboard",
        elements: scene.elements ?? [],
        appState: scene.appState ?? {},
        files: scene.files ?? {},
      }),
    );
  }

  const [templateRows, automationRows, runRows, inboxRows, reviewRows, commentRows] =
    await Promise.all([
      db.select().from(templates).where(eq(templates.userId, userId)),
      db.select().from(automations).where(eq(automations.userId, userId)),
      db.select().from(agentRuns).where(eq(agentRuns.userId, userId)),
      db.select().from(inboxItems).where(eq(inboxItems.userId, userId)),
      db.select().from(weeklyReviews).where(eq(weeklyReviews.userId, userId)),
      db
        .select({
          id: comments.id,
          body: comments.body,
          createdAt: comments.createdAt,
          on: commentThreads.targetType,
          itemId: commentThreads.targetId,
        })
        .from(comments)
        .innerJoin(commentThreads, eq(commentThreads.id, comments.threadId))
        .where(and(eq(comments.authorId, userId), isNull(comments.deletedAt))),
    ]);
  add("templates.json", json(strip(templateRows)));
  add("automations.json", json(strip(automationRows)));
  add("agent-runs.json", json(strip(runRows)));
  add("inbox.json", json(strip(inboxRows)));
  add("weekly-reviews.json", json(strip(reviewRows)));
  // Comments the person wrote: their own words. A mention is kept as written, without saying who it names.
  add(
    "comments.json",
    json(
      commentRows.map((c) => ({ ...c, body: c.body.replace(/@\[[0-9a-f-]{36}\]/gi, "@someone") })),
    ),
  );
  add("memories.json", json(await exportMemories(userId)));

  const [[profile], [preferences], deviceRows] = await Promise.all([
    db
      .select({ name: user.name, email: user.email, createdAt: user.createdAt })
      .from(user)
      .where(eq(user.id, userId)),
    db.select().from(userPreferences).where(eq(userPreferences.userId, userId)),
    db
      .select({ name: devices.name, platform: devices.platform, firstSeenAt: devices.firstSeenAt })
      .from(devices)
      .where(eq(devices.userId, userId)),
  ]);
  add(
    "account.json",
    json({
      profile,
      preferences: preferences ? strip([preferences])[0] : null,
      devices: deviceRows,
    }),
  );

  // Attached files the person owns, at their own names, while they fit under the cap.
  const fileRows = await db
    .select()
    .from(attachments)
    .where(
      and(
        eq(attachments.userId, userId),
        eq(attachments.status, "READY"),
        isNull(attachments.deletedAt),
      ),
    )
    .orderBy(asc(attachments.createdAt));
  const plan = planFiles(fileRows.map((f) => ({ ...f, size: f.sizeBytes })));
  const missing: string[] = plan.skipped.map((f) => `${f.originalName} (too large for one export)`);
  let files = 0;
  for (const file of storage ? plan.included : []) {
    const found = await storage!.read(file.storageKey, file.sizeBytes + 1024).catch(() => null);
    if (!found) {
      missing.push(`${file.originalName} (couldn't be read)`);
      continue;
    }
    add(`files/${safeName(file.originalName, "file")}`, found.bytes, 0);
    files += 1;
  }
  if (!storage && fileRows.length > 0)
    missing.push("Attached files (file storage isn't available)");

  add("README.txt", strToU8(readme(now, missing)));
  return { zip: zipSync(out), files, skipped: missing.length };
}

function readme(now: Date, missing: string[]): string {
  const lines = [
    "Your Dayboard export",
    `Made on ${now.toISOString().slice(0, 10)}.`,
    "",
    "notes/                Your notes as Markdown, with their project, tags and links at the top.",
    "journal/              Your journal entries, one file for each day.",
    "canvases/             Your canvases. Open them in Excalidraw.",
    "files/                Files you attached.",
    "tasks.json, todos.json, projects.json, tags.json, inbox.json",
    "templates.json, memories.json, automations.json, agent-runs.json, weekly-reviews.json",
    "comments.json         Comments you wrote.",
    "account.json          Your profile, settings and device names.",
    "",
    "It holds only your own things. What others shared with you, and their comments, are not included.",
    "Items in Trash are included and marked as deleted. Calendar events are copies of your calendar and are not included.",
  ];
  if (missing.length > 0) lines.push("", "Not included:", ...missing.map((m) => `- ${m}`));
  return `${lines.join("\n")}\n`;
}
