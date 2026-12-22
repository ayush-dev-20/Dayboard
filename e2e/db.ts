import postgres from "postgres";
import { E2E_DATABASE_URL } from "./env";

// Direct access to the test database, so tests can assert what really happened to the data.
const sql = postgres(E2E_DATABASE_URL, { max: 2 });

export async function findUser(email: string) {
  const [row] = await sql<{ id: string; email_verified: boolean; name: string }[]>`
    select id, email_verified, name from "user" where lower(email) = lower(${email})`;
  return row ?? null;
}

export async function preferencesFor(userId: string) {
  const [row] = await sql<
    {
      theme: string;
      timezone: string;
      default_task_priority: string;
      start_of_day: string;
      week_start: number;
      ai_enabled: boolean;
      onboarded_at: Date | null;
    }[]
  >`select theme, timezone, default_task_priority, start_of_day, week_start, ai_enabled, onboarded_at
    from user_preferences where user_id = ${userId}`;
  return row ?? null;
}

/** How many rows of each auth/app table still belong to this user. */
export async function rowCountsFor(userId: string) {
  const [row] = await sql<{ users: number; sessions: number; accounts: number; prefs: number }[]>`
    select
      (select count(*)::int from "user" where id = ${userId}) as users,
      (select count(*)::int from session where user_id = ${userId}) as sessions,
      (select count(*)::int from account where user_id = ${userId}) as accounts,
      (select count(*)::int from user_preferences where user_id = ${userId}) as prefs`;
  return row!;
}

/** Makes every session of this user look like it was created `minutes` ago. */
export async function ageSessions(userId: string, minutes: number) {
  await sql`update session set created_at = now() - make_interval(mins => ${minutes}) where user_id = ${userId}`;
}

export async function closeDb() {
  await sql.end();
}

type TaskSeed = {
  title: string;
  status?: "INBOX" | "PLANNED" | "IN_PROGRESS" | "WAITING" | "DONE" | "CANCELLED";
  priority?: "NONE" | "LOW" | "MEDIUM" | "HIGH";
  emoji?: string;
  dueDate?: string | null;
  dueTime?: string | null;
  recurrenceRule?: string | null;
  parentTaskId?: string | null;
  /** A task in a project (V3 feature 06 uses it for shared projects). */
  projectId?: string | null;
  sortOrder?: number;
};

let seedOrder = 0;

/** Inserts a task directly, for tests that need specific dates or states without clicking through the UI. */
export async function insertTask(userId: string, seed: TaskSeed) {
  seedOrder += 1;
  const done = seed.status === "DONE";
  const [row] = await sql<{ id: string }[]>`
    insert into tasks (id, user_id, title, status, priority, emoji, due_date, due_time, recurrence_rule,
                       parent_task_id, completed_at, sort_order, project_id)
    values (gen_random_uuid(), ${userId}, ${seed.title}, ${seed.status ?? "PLANNED"}, ${seed.priority ?? "NONE"},
            ${seed.emoji ?? null}, ${seed.dueDate ?? null}, ${seed.dueTime ?? null}, ${seed.recurrenceRule ?? null},
            ${seed.parentTaskId ?? null}, ${done ? sql`now()` : null}, ${seed.sortOrder ?? seedOrder * 1024}, ${seed.projectId ?? null})
    returning id`;
  return row!.id;
}

export async function taskByTitle(userId: string, title: string) {
  const rows = await sql<
    {
      id: string;
      status: string;
      priority: string;
      emoji: string | null;
      due_date: string | null;
      due_time: string | null;
      recurrence_rule: string | null;
      description_text: string | null;
      description_json: unknown;
      deleted_at: Date | null;
      archived_at: Date | null;
      parent_task_id: string | null;
      completed_at: Date | null;
    }[]
  >`select id, status, priority, emoji, to_char(due_date, 'YYYY-MM-DD') as due_date, due_time::text as due_time,
           recurrence_rule, description_text, description_json, deleted_at, archived_at, parent_task_id, completed_at
    from tasks where user_id = ${userId} and title = ${title} order by created_at`;
  return rows;
}

export async function insertTodo(
  userId: string,
  seed: { title: string; emoji?: string; dueDate?: string; isComplete?: boolean },
) {
  seedOrder += 1;
  const [row] = await sql<{ id: string }[]>`
    insert into todos (id, user_id, title, emoji, due_date, is_complete, completed_at, sort_order)
    values (gen_random_uuid(), ${userId}, ${seed.title}, ${seed.emoji ?? null}, ${seed.dueDate ?? null},
            ${seed.isComplete ?? false}, ${seed.isComplete ? sql`now()` : null}, ${seedOrder * 1024})
    returning id`;
  return row!.id;
}

export async function todoByTitle(userId: string, title: string) {
  const rows = await sql<
    {
      id: string;
      emoji: string | null;
      is_complete: boolean;
      deleted_at: Date | null;
      due_date: string | null;
    }[]
  >`select id, emoji, is_complete, deleted_at, to_char(due_date, 'YYYY-MM-DD') as due_date
    from todos where user_id = ${userId} and title = ${title} order by created_at`;
  return rows;
}

// ---- Projects, notes and tags (feature 03) --------------------------------------------------

type ProjectSeed = {
  name: string;
  color?: string;
  status?: "ACTIVE" | "ON_HOLD" | "COMPLETED" | "ARCHIVED";
};

export async function insertProject(userId: string, seed: ProjectSeed) {
  const status = seed.status ?? "ACTIVE";
  const [row] = await sql<{ id: string }[]>`
    insert into projects (id, user_id, name, color, status, archived_at)
    values (gen_random_uuid(), ${userId}, ${seed.name}, ${seed.color ?? "slate"}::color_token, ${status}::project_status,
            ${status === "ARCHIVED" ? sql`now()` : null})
    returning id`;
  return row!.id;
}

export async function projectByName(userId: string, name: string) {
  const [row] = await sql<
    {
      id: string;
      status: string;
      color: string;
      description: string | null;
      deleted_at: Date | null;
    }[]
  >`select id, status::text, color::text, description, deleted_at from projects where user_id = ${userId} and name = ${name} order by created_at`;
  return row ?? null;
}

const docOf = (text: string) => ({
  type: "doc",
  content: text ? [{ type: "paragraph", content: [{ type: "text", text }] }] : [],
});

export async function insertNote(
  userId: string,
  seed: {
    title: string;
    text?: string;
    projectId?: string | null;
    emoji?: string;
    archived?: boolean;
    /** A sub-note: its parent (the depth follows the parent's) and its place among siblings. */
    parentId?: string | null;
    sortOrder?: number;
  },
) {
  const text = seed.text ?? "";
  const [parent] = seed.parentId
    ? await sql<{ depth: number }[]>`select depth from notes where id = ${seed.parentId}`
    : [];
  const [row] = await sql<{ id: string }[]>`
    insert into notes (id, user_id, title, emoji, project_id, content_json, content_text, archived_at,
                       parent_note_id, depth, sort_order)
    values (gen_random_uuid(), ${userId}, ${seed.title}, ${seed.emoji ?? null}, ${seed.projectId ?? null},
            ${sql.json(docOf(text))}, ${text}, ${seed.archived ? sql`now()` : null},
            ${seed.parentId ?? null}, ${(parent?.depth ?? 0) + 1}, ${seed.sortOrder ?? 0})
    returning id`;
  return row!.id;
}

/** Many top-level notes at once, ordered as given (the first is first in the tree). */
export async function insertManyNotes(userId: string, count: number, prefix = "Bulk note") {
  await sql`
    insert into notes (id, user_id, title, content_json, content_text, sort_order)
    select gen_random_uuid(), ${userId}, ${prefix} || ' ' || lpad(g::text, 3, '0'),
           ${sql.json(docOf(""))}, '', g * 1024
    from generate_series(1, ${count}) g`;
}

/** A note whose text is exactly this document (links and sub-note blocks). */
export async function setNoteDoc(noteId: string, doc: unknown, text = "") {
  await sql`update notes set content_json = ${sql.json(doc as never)}, content_text = ${text},
            version = version + 1 where id = ${noteId}`;
}

export async function noteTreeInfo(noteId: string) {
  const [row] = await sql<
    {
      parent_note_id: string | null;
      depth: number;
      deleted_at: Date | null;
      archived_at: Date | null;
      deleted_cascade_id: string | null;
      content_text: string;
      sort_order: number;
    }[]
  >`select parent_note_id, depth, deleted_at, archived_at, deleted_cascade_id, content_text, sort_order
    from notes where id = ${noteId}`;
  return row ?? null;
}

/** The note's own text blocks and links, from the saved document. */
export async function noteDoc(noteId: string) {
  const [row] = await sql<{ content_json: { content?: unknown[] } }[]>`
    select content_json from notes where id = ${noteId}`;
  return row?.content_json ?? null;
}

export async function backlinkRows(targetNoteId: string) {
  return sql<{ source_type: string; source_id: string; snippet: string }[]>`
    select source_type, source_id, snippet from note_links where target_note_id = ${targetNoteId}`;
}

export async function childNoteIds(parentId: string) {
  const rows = await sql<{ id: string }[]>`
    select id from notes where parent_note_id = ${parentId} and deleted_at is null
    order by sort_order, created_at desc`;
  return rows.map((r) => r.id);
}

/** A note with an exact document, for tests that need specific formatting (a bold list item, a link). */
export async function insertNoteDoc(userId: string, title: string, doc: unknown, text: string) {
  const [row] = await sql<{ id: string }[]>`
    insert into notes (id, user_id, title, content_json, content_text)
    values (gen_random_uuid(), ${userId}, ${title}, ${sql.json(doc as never)}, ${text})
    returning id`;
  return row!.id;
}

export async function noteByTitle(userId: string, title: string) {
  const [row] = await sql<
    {
      id: string;
      title: string;
      content_text: string;
      content_json: { content?: { type: string }[] };
      version: number;
      emoji: string | null;
      project_id: string | null;
      deleted_at: Date | null;
      archived_at: Date | null;
    }[]
  >`select id, title, content_text, content_json, version, emoji, project_id, deleted_at, archived_at
    from notes where user_id = ${userId} and title = ${title} order by created_at`;
  return row ?? null;
}

export async function notesOf(userId: string) {
  return sql<{ id: string; title: string; content_text: string; version: number }[]>`
    select id, title, content_text, version from notes where user_id = ${userId} and deleted_at is null order by created_at`;
}

/** Simulates another tab or device saving the note: new text, version bumped. */
export async function saveNoteElsewhere(noteId: string, text: string) {
  await sql`update notes set content_json = ${sql.json(docOf(text))}, content_text = ${text},
            version = version + 1, updated_at = now() where id = ${noteId}`;
}

export async function insertTag(userId: string, name: string, color?: string) {
  const [row] = await sql<{ id: string }[]>`
    insert into tags (id, user_id, name, normalized_name, color)
    values (gen_random_uuid(), ${userId}, ${name}, ${name.toLowerCase()}, ${color ?? null}::color_token)
    returning id`;
  return row!.id;
}

export async function tagByName(userId: string, name: string) {
  const [row] = await sql<{ id: string; name: string; color: string | null }[]>`
    select id, name, color::text from tags where user_id = ${userId} and lower(name) = lower(${name})`;
  return row ?? null;
}

export async function tagCount(userId: string) {
  const [row] = await sql<
    { n: number }[]
  >`select count(*)::int n from tags where user_id = ${userId}`;
  return row!.n;
}

export async function tagTask(taskId: string, tagId: string, userId: string) {
  await sql`insert into task_tags (task_id, tag_id, user_id) values (${taskId}, ${tagId}, ${userId})`;
}

export async function tagNote(noteId: string, tagId: string, userId: string) {
  await sql`insert into note_tags (note_id, tag_id, user_id) values (${noteId}, ${tagId}, ${userId})`;
}

export async function tagsOfTask(taskId: string) {
  return sql<{ name: string }[]>`
    select t.name from task_tags tt join tags t on t.id = tt.tag_id where tt.task_id = ${taskId} order by t.name`;
}

export async function setTaskProject(taskId: string, projectId: string | null) {
  await sql`update tasks set project_id = ${projectId} where id = ${taskId}`;
}

export async function linkTaskToNote(taskId: string, noteId: string, userId: string) {
  await sql`insert into task_notes (task_id, note_id, user_id) values (${taskId}, ${noteId}, ${userId})`;
}

export async function linkedNoteIds(taskId: string) {
  const rows = await sql<
    { note_id: string }[]
  >`select note_id from task_notes where task_id = ${taskId}`;
  return rows.map((r) => r.note_id);
}

export async function taskProject(taskId: string) {
  const [row] = await sql<
    { project_id: string | null }[]
  >`select project_id from tasks where id = ${taskId}`;
  return row?.project_id ?? null;
}

export async function todoProject(todoId: string) {
  const [row] = await sql<
    { project_id: string | null }[]
  >`select project_id from todos where id = ${todoId}`;
  return row?.project_id ?? null;
}

// ---- Inbox, Today, Search and Trash (feature 04) --------------------------------------------

export async function insertInboxItem(
  userId: string,
  text: string,
  status: "OPEN" | "ARCHIVED" = "OPEN",
) {
  const [row] = await sql<{ id: string }[]>`
    insert into inbox_items (id, user_id, text, status) values (gen_random_uuid(), ${userId}, ${text}, ${status}::inbox_status)
    returning id`;
  return row!.id;
}

export async function inboxItemsOf(userId: string) {
  return sql<
    {
      id: string;
      text: string;
      status: string;
      deleted_at: Date | null;
      converted_refs: { type: string; id: string }[] | null;
    }[]
  >`
    select id, text, status::text, deleted_at, converted_refs from inbox_items where user_id = ${userId} order by created_at`;
}

export async function focusTaskOf(userId: string) {
  const [row] = await sql<
    { focus_task_id: string | null }[]
  >`select focus_task_id from user_preferences where user_id = ${userId}`;
  return row?.focus_task_id ?? null;
}

type Table = "tasks" | "todos" | "notes" | "projects" | "inbox_items";

/** Moves a row to Trash directly, for tests that need many trashed items without clicking through the UI. */
export async function trashRow(table: Table, id: string) {
  await sql`update ${sql(table)} set deleted_at = now() where id = ${id}`;
}

export async function rowExists(table: Table, id: string) {
  const [row] = await sql<
    { n: number }[]
  >`select count(*)::int n from ${sql(table)} where id = ${id}`;
  return row!.n > 0;
}

export async function taskDeletedAt(id: string) {
  const [row] = await sql<
    { deleted_at: Date | null }[]
  >`select deleted_at from tasks where id = ${id}`;
  return row?.deleted_at ?? null;
}

export async function setTaskDescription(taskId: string, text: string) {
  await sql`update tasks set description_text = ${text} where id = ${taskId}`;
}

export async function tasksCreatedFor(userId: string) {
  return sql<{ id: string; title: string; status: string; due_date: string | null }[]>`
    select id, title, status::text, to_char(due_date, 'YYYY-MM-DD') as due_date from tasks where user_id = ${userId} order by created_at`;
}

// ---- AI assistant (feature 05) ----------------------------------------------------------------

export async function aiUsageOf(userId: string) {
  return sql<{ feature: string; status: string; provider: string }[]>`
    select feature::text, status::text, provider from ai_usage where user_id = ${userId} order by created_at`;
}

/** Fills the per-minute window with `count` successful calls, so the next one is rate-limited. */
export async function fillAiMinute(userId: string, count: number) {
  await sql`
    insert into ai_usage (id, user_id, feature, provider, model, status, prompt_version, created_at)
    select gen_random_uuid(), ${userId}, 'ASK'::ai_feature, 'mock', 'mock', 'SUCCESS'::ai_usage_status, 'ASK_V1',
           now() - make_interval(secs => g)
    from generate_series(1, ${count}) as g`;
}

export async function inboxSuggestionOf(id: string) {
  const [row] = await sql<
    { ai_suggestion: unknown }[]
  >`select ai_suggestion from inbox_items where id = ${id}`;
  return row?.ai_suggestion ?? null;
}

export async function dailySuggestionsOf(userId: string) {
  return sql<{ local_date: string; text: string; refresh_count: number }[]>`
    select local_date::text, text, refresh_count from ai_daily_suggestions where user_id = ${userId}`;
}

export async function taskDescriptionText(taskId: string) {
  const [row] = await sql<{ description_text: string | null }[]>`
    select description_text from tasks where id = ${taskId}`;
  return row?.description_text ?? null;
}

export async function clearDailySuggestions(userId: string) {
  await sql`delete from ai_daily_suggestions where user_id = ${userId}`;
}

/** Switches the person's AI preference without going through Settings. */
export async function setAiEnabled(userId: string, enabled: boolean) {
  await sql`update user_preferences set ai_enabled = ${enabled} where user_id = ${userId}`;
}

// ---- Views (feature 06) ----------------------------------------------------------------------

/** The person's live views of a collection, in tab order, with their saved config. */
export async function viewsOf(userId: string, collection: "TASKS" | "TODOS" | "NOTES") {
  return sql<
    {
      id: string;
      name: string;
      type: string;
      emoji: string | null;
      config: Record<string, unknown>;
    }[]
  >`select id, name, type::text, emoji, config from collection_views
    where user_id = ${userId} and collection = ${collection}::view_collection and deleted_at is null
    order by position`;
}

/** Many tasks at once, for tests of how a long list behaves. */
export async function insertManyTasks(userId: string, count: number, prefix = "Bulk") {
  await sql`
    insert into tasks (id, user_id, title, status, priority, sort_order, due_date)
    select gen_random_uuid(), ${userId}, ${prefix} || ' ' || g, (array['INBOX','PLANNED','IN_PROGRESS','WAITING'])[1 + g % 4]::task_status,
           (array['NONE','LOW','MEDIUM','HIGH'])[1 + g % 4]::task_priority, g * 1024,
           case when g % 3 = 0 then null else current_date + (g % 20) end
    from generate_series(1, ${count}) g`;
}

export async function todoDueDate(todoId: string) {
  const [row] = await sql<
    { d: string | null }[]
  >`select to_char(due_date, 'YYYY-MM-DD') d from todos where id = ${todoId}`;
  return row?.d ?? null;
}

export async function taskDueDate(taskId: string) {
  const [row] = await sql<
    { d: string | null }[]
  >`select to_char(due_date, 'YYYY-MM-DD') d from tasks where id = ${taskId}`;
  return row?.d ?? null;
}

/** Changes made behind the app's back, as another window or device would. */
export async function trashNoteElsewhere(noteId: string) {
  await sql`update notes set deleted_at = now() where id = ${noteId}`;
}

export async function purgeNoteElsewhere(noteId: string) {
  await sql`delete from notes where id = ${noteId}`;
}

/** A backlink row, as the app writes when a document with a link is saved. */
export async function insertBacklink(
  userId: string,
  sourceType: "NOTE" | "TASK",
  sourceId: string,
  targetNoteId: string,
  snippet = "",
) {
  await sql`insert into note_links (source_type, source_id, target_note_id, user_id, snippet)
            values (${sourceType}, ${sourceId}, ${targetNoteId}, ${userId}, ${snippet})`;
}

export async function restoreNoteElsewhere(noteId: string) {
  await sql`update notes set deleted_at = null, deleted_cascade_id = null where id = ${noteId}`;
}

// ---- Files (V2 feature 09) -------------------------------------------------------------------

export async function attachmentsOf(ownerId: string) {
  return sql<
    {
      id: string;
      original_name: string;
      mime_type: string;
      size_bytes: number;
      status: string;
      storage_key: string;
      width: number | null;
      height: number | null;
    }[]
  >`select id, original_name, mime_type, size_bytes, status, storage_key, width, height
    from attachments where owner_id = ${ownerId} order by created_at`;
}

export async function attachmentStatus(id: string) {
  const [row] = await sql<{ status: string }[]>`select status from attachments where id = ${id}`;
  return row?.status ?? null;
}

/** A ready file of this size, so a quota can be filled without uploading. */
export async function insertReadyAttachment(
  userId: string,
  ownerId: string,
  sizeBytes: number,
  ownerType: "NOTE" | "TASK" | "PROJECT" = "NOTE",
) {
  const [row] = await sql<{ id: string }[]>`
    insert into attachments (id, user_id, owner_type, owner_id, storage_key, original_name, mime_type,
                             size_bytes, status, finalized_at)
    values (gen_random_uuid(), ${userId}, ${ownerType}, ${ownerId}, 'e2e/' || gen_random_uuid()::text,
            'filler.pdf', 'application/pdf', ${sizeBytes}, 'READY', now())
    returning id`;
  return row!.id;
}

// ---- The assistant (feature 11) ---------------------------------------------------------------

export async function auditRows(userId: string) {
  return sql<
    { source: string; action: string; proposal_id: string; summary: string; entity_refs: unknown }[]
  >`select source, action, proposal_id, summary, entity_refs from audit_log where user_id = ${userId} order by created_at`;
}

export async function aiUsageFeatures(userId: string) {
  const rows = await sql<{ feature: string; status: string }[]>`
    select feature::text, status::text from ai_usage where user_id = ${userId} order by created_at`;
  return rows;
}

export async function taskTitlesOf(userId: string) {
  const rows = await sql<{ title: string }[]>`
    select title from tasks where user_id = ${userId} and deleted_at is null order by title`;
  return rows.map((r) => r.title);
}

export async function setAssistantLauncher(userId: string, enabled: boolean) {
  await sql`update user_preferences set assistant_launcher = ${enabled} where user_id = ${userId}`;
}

// Calendar (V2 feature 12). The mock calendar's sample events sit at fixed times of day in UTC, so a test sets its
// person to UTC with a midnight rollover and "today" is the same date for both.
export async function setDayPrefs(userId: string, timezone: string, startOfDay: string) {
  await sql`update user_preferences set timezone = ${timezone}, start_of_day = ${startOfDay} where user_id = ${userId}`;
}

export async function calendarCounts(userId: string) {
  const [row] = await sql<{ accounts: number; sources: number; events: number }[]>`
    select
      (select count(*)::int from calendar_accounts where user_id = ${userId}) as accounts,
      (select count(*)::int from calendar_sources where user_id = ${userId}) as sources,
      (select count(*)::int from calendar_events where user_id = ${userId}) as events`;
  return row!;
}

export async function setCalendarStatus(userId: string, status: "ACTIVE" | "NEEDS_RECONNECT") {
  await sql`update calendar_accounts set status = ${status} where user_id = ${userId}`;
}

// ---- Voice capture (V2 feature 13) -----------------------------------------------------------

export async function voiceCapturesOf(userId: string) {
  return sql<
    {
      id: string;
      status: string;
      storage_key: string | null;
      transcript: string | null;
      keep_audio: boolean;
      error_code: string | null;
      duration_ms: number;
    }[]
  >`select id, status, storage_key, transcript, keep_audio, error_code, duration_ms
    from voice_captures where user_id = ${userId} order by created_at`;
}

export async function todoTitlesOf(userId: string) {
  const rows = await sql<{ title: string }[]>`
    select title from todos where user_id = ${userId} and deleted_at is null order by title`;
  return rows.map((r) => r.title);
}

export async function noteTitlesOf(userId: string) {
  const rows = await sql<{ title: string }[]>`
    select title from notes where user_id = ${userId} and deleted_at is null order by title`;
  return rows.map((r) => r.title);
}

export async function taskPriorityAndDue(userId: string, title: string) {
  const [row] = await sql<
    { priority: string; due_date: string | null; project_id: string | null }[]
  >`
    select priority::text, to_char(due_date, 'YYYY-MM-DD') as due_date, project_id
    from tasks where user_id = ${userId} and title = ${title} and deleted_at is null`;
  return row ?? null;
}

export async function setVoiceEnabled(userId: string, enabled: boolean) {
  await sql`update user_preferences set voice_capture_enabled = ${enabled} where user_id = ${userId}`;
}

export async function taskIdsOf(userId: string) {
  const rows = await sql<
    { id: string }[]
  >`select id from tasks where user_id = ${userId} order by created_at`;
  return rows.map((r) => r.id);
}

// ---- Weekly review (V2 feature 15) ----------------------------------------------------------

export async function reviewsOf(userId: string) {
  return sql<
    {
      id: string;
      week_start: string;
      partial: boolean;
      status: string;
      suggestions_status: string;
      suggestions_error: string | null;
      viewed_at: Date | null;
      dismissed_at: Date | null;
      carry_applied_at: Date | null;
    }[]
  >`select id, to_char(week_start, 'YYYY-MM-DD') as week_start, partial, status, suggestions_status,
           suggestions_error, viewed_at, dismissed_at, carry_applied_at
    from weekly_reviews where user_id = ${userId} order by week_start desc`;
}

/** A review with nothing in it, for tests of the card and the history (the page renders whatever is stored). */
export function emptyFacts(weekStart: string, weekEnd: string) {
  return {
    version: 1,
    weekStart,
    weekEnd,
    asOf: weekEnd,
    computedAt: new Date().toISOString(),
    completed: { tasks: 3, todos: 1, byProject: [], recent: [] },
    overdue: { count: 0, carriedForward: 0, items: [] },
    notes: { created: 0, edited: 0, titles: [] },
    projects: { active: [], quiet: [] },
    calendar: null,
    postponements: { enough: false, items: [] },
    inbox: { captured: 0, processed: 0 },
  };
}

export async function insertReview(
  userId: string,
  seed: { weekStart: string; weekEnd: string; partial?: boolean; viewed?: boolean },
) {
  const [row] = await sql<{ id: string }[]>`
    insert into weekly_reviews (id, user_id, week_start, week_end, status, facts, partial, suggestions_status,
                                suggestions_error, generated_at, viewed_at)
    values (gen_random_uuid(), ${userId}, ${seed.weekStart}, ${seed.weekEnd}, 'READY',
            ${sql.json(emptyFacts(seed.weekStart, seed.weekEnd))}, ${seed.partial ?? false}, 'OFF', 'AI_OFF', now(),
            ${seed.viewed ? sql`now()` : null})
    returning id`;
  return row!.id;
}

export async function setReviewPrefs(
  userId: string,
  values: { enabled?: boolean; day?: number | null; hour?: number },
) {
  if (values.enabled !== undefined) {
    await sql`update user_preferences set weekly_review_enabled = ${values.enabled} where user_id = ${userId}`;
  }
  if (values.day !== undefined) {
    await sql`update user_preferences set weekly_review_day = ${values.day} where user_id = ${userId}`;
  }
  if (values.hour !== undefined) {
    await sql`update user_preferences set weekly_review_hour = ${values.hour} where user_id = ${userId}`;
  }
}

export async function reviewPrefsOf(userId: string) {
  const [row] = await sql<{ enabled: boolean; day: number | null; hour: number }[]>`
    select weekly_review_enabled as enabled, weekly_review_day as day, weekly_review_hour as hour
    from user_preferences where user_id = ${userId}`;
  return row!;
}

/** Two later-dated moves of one task, as the schedule history would hold them. */
export async function insertPostponements(userId: string, taskId: string) {
  await sql`
    insert into task_schedule_history (id, user_id, task_id, from_date, to_date, reason, changed_at)
    values (gen_random_uuid(), ${userId}, ${taskId}, '2026-01-01', '2026-01-03', 'MANUAL', now() - interval '3 days'),
           (gen_random_uuid(), ${userId}, ${taskId}, '2026-01-03', '2026-01-06', 'MANUAL', now() - interval '1 day')`;
}

/** Moves the start of schedule history, so "not enough history" can be told from enough. Returns the old value. */
export async function setHistoryEpoch(daysAgo: number): Promise<Date> {
  const [old] = await sql<{ started_at: Date }[]>`
    select started_at from feature_epochs where name = 'task_schedule_history'`;
  await sql`update feature_epochs set started_at = now() - make_interval(days => ${daysAgo})
            where name = 'task_schedule_history'`;
  return old!.started_at;
}

export async function restoreHistoryEpoch(startedAt: Date) {
  await sql`update feature_epochs set started_at = ${startedAt} where name = 'task_schedule_history'`;
}

export async function scheduleHistoryOf(taskId: string) {
  return sql<{ from_date: string | null; to_date: string | null; reason: string }[]>`
    select to_char(from_date, 'YYYY-MM-DD') as from_date, to_char(to_date, 'YYYY-MM-DD') as to_date, reason
    from task_schedule_history where task_id = ${taskId} order by changed_at`;
}

export async function taskDueAndStatus(taskId: string) {
  const [row] = await sql<{ due_date: string | null; status: string; archived: boolean }[]>`
    select to_char(due_date, 'YYYY-MM-DD') as due_date, status::text, archived_at is not null as archived
    from tasks where id = ${taskId}`;
  return row ?? null;
}

export async function weeklyReviewAuditOf(userId: string) {
  return sql<{ summary: string; source: string }[]>`
    select summary, source from audit_log where user_id = ${userId} and source = 'WEEKLY_REVIEW' order by created_at`;
}

/** Turns a "week so far" review into the finished one (what the end-of-week job would have made). */
export async function setFinal(userId: string) {
  await sql`update weekly_reviews set partial = false, viewed_at = null, dismissed_at = null where user_id = ${userId}`;
}

// -- Push notifications and reminders (V2 feature 14) --------------------------------------------------------------

export async function remindersOf(taskId: string) {
  return sql<
    {
      id: string;
      kind: string;
      status: string;
      remind_at: Date;
      snoozed_until: Date | null;
      spec: unknown;
    }[]
  >`select id, kind, status, remind_at, snoozed_until, spec from task_reminders where task_id = ${taskId} order by remind_at`;
}

/** A reminder that is due (or will be, at `remindAt`), made directly, for tests of the app and of delivery. */
export async function insertReminder(
  userId: string,
  taskId: string,
  seed: { remindAt: Date; status?: string; kind?: string; spec?: unknown },
) {
  const [row] = await sql<{ id: string }[]>`
    insert into task_reminders (id, user_id, task_id, remind_at, kind, spec, status)
    values (gen_random_uuid(), ${userId}, ${taskId}, ${seed.remindAt}, ${seed.kind ?? "CUSTOM"},
            ${sql.json((seed.spec ?? { type: "at" }) as never)}, ${seed.status ?? "PENDING"})
    returning id`;
  return row!.id;
}

export async function insertPushSubscription(
  userId: string,
  endpoint: string,
  deviceId = crypto.randomUUID(),
) {
  const [row] = await sql<{ id: string }[]>`
    insert into push_subscriptions (id, user_id, device_id, endpoint, p256dh, auth, user_agent_label, last_seen_at)
    values (gen_random_uuid(), ${userId}, ${deviceId}, ${endpoint}, 'BPubKey12345678', 'AuthKey123456',
            'Chrome on Mac', now() - interval '1 hour')
    returning id`;
  return row!.id;
}

export async function pushSubscriptionsOf(userId: string) {
  return sql<{ id: string; endpoint: string; revoked: boolean; user_agent_label: string }[]>`
    select id, endpoint, revoked_at is not null as revoked, user_agent_label
    from push_subscriptions where user_id = ${userId} order by created_at`;
}

/** The tab was last seen long ago, so the device is pushed to rather than treated as open. */
export async function ageSubscriptions(userId: string) {
  await sql`update push_subscriptions set last_seen_at = now() - interval '1 hour' where user_id = ${userId}`;
}

export async function notificationLogOf(userId: string) {
  return sql<{ category: string; status: string; dedupe_key: string }[]>`
    select category, status, dedupe_key from notification_log where user_id = ${userId} order by created_at`;
}

export async function setQuietHoursDb(userId: string, start: string | null, end: string | null) {
  await sql`update user_preferences set quiet_hours_start = ${start}, quiet_hours_end = ${end} where user_id = ${userId}`;
}

export async function setCategoryDb(userId: string, category: string, enabled: boolean) {
  await sql`
    insert into notification_preferences (user_id, category, enabled) values (${userId}, ${category}, ${enabled})
    on conflict (user_id, category) do update set enabled = excluded.enabled`;
}

/** Makes the reminder scan due now, so the next tick looks for due reminders. */
export async function makeReminderScanDue() {
  await sql`update job_schedules set next_run_at = now() where name in ('reminders.scan', 'overdue.scan')`;
}

export async function notificationSettingsOf(userId: string) {
  const [row] = await sql<
    { lead: number; titles: boolean; quiet_start: string | null; quiet_end: string | null }[]
  >`select default_reminder_lead_minutes as lead, notify_show_titles as titles,
           to_char(quiet_hours_start, 'HH24:MI') as quiet_start, to_char(quiet_hours_end, 'HH24:MI') as quiet_end
    from user_preferences where user_id = ${userId}`;
  const categories = await sql<{ category: string; enabled: boolean }[]>`
    select category, enabled from notification_preferences where user_id = ${userId} order by category`;
  return { ...row!, categories };
}

// -- Canvases (V3 feature 01) -------------------------------------------------------------------------------------

export type CanvasRow = {
  id: string;
  title: string;
  kind: string;
  version: number;
  element_count: number;
  scene_text: string;
  scene: { v: number; elements: Record<string, unknown>[]; appState: Record<string, unknown> };
  deleted_at: Date | null;
  archived_at: Date | null;
  project_id: string | null;
};

export async function canvasesOf(userId: string) {
  return sql<CanvasRow[]>`
    select id, title, kind, version, element_count, scene_text, scene_json as scene, deleted_at, archived_at, project_id
    from canvases where user_id = ${userId} order by created_at`;
}

export async function insertCanvas(
  userId: string,
  seed: {
    title?: string;
    scene?: unknown;
    archived?: boolean;
    deleted?: boolean;
    text?: string;
    count?: number;
    projectId?: string | null;
  },
) {
  const scene = seed.scene ?? { v: 1, elements: [], appState: {} };
  const [row] = await sql<{ id: string }[]>`
    insert into canvases (id, user_id, title, kind, scene_json, scene_text, element_count, archived_at, deleted_at, project_id)
    values (gen_random_uuid(), ${userId}, ${seed.title ?? ""}, 'DRAWING', ${sql.json(scene as never)},
            ${seed.text ?? seed.title ?? ""}, ${seed.count ?? 0}, ${seed.archived ? sql`now()` : null},
            ${seed.deleted ? sql`now()` : null}, ${seed.projectId ?? null})
    returning id`;
  return row!.id;
}

/** Saves a scene as another window would: the version goes up, so the open page's next save is stale. */
export async function saveCanvasElsewhere(canvasId: string, text: string) {
  const scene = {
    v: 1,
    elements: [
      {
        id: "elsewhere1",
        type: "text",
        x: 0,
        y: 0,
        width: 100,
        height: 20,
        text,
        isDeleted: false,
      },
    ],
    appState: {},
  };
  await sql`
    update canvases set scene_json = ${sql.json(scene as never)}, scene_text = ${text}, element_count = 1,
                        version = version + 1 where id = ${canvasId}`;
}

export async function taskCanvasLinks(taskId: string) {
  return sql<
    { canvas_id: string }[]
  >`select canvas_id from task_canvases where task_id = ${taskId}`;
}

export async function auditRowsOf(userId: string) {
  return sql<
    { source: string; action: string; summary: string; proposal_id: string; entity_refs: unknown }[]
  >`
    select source, action, summary, proposal_id, entity_refs from audit_log where user_id = ${userId} order by created_at`;
}

// ---- Journal (V3 feature 02) ----

/** A journal entry for a given day, written straight to the table. */
export async function insertJournalEntry(
  userId: string,
  date: string,
  seed: { title?: string; text?: string; archived?: boolean; deleted?: boolean } = {},
) {
  const text = seed.text ?? "";
  const [row] = await sql<{ id: string }[]>`
    insert into notes (id, user_id, title, content_json, content_text, journal_date, archived_at, deleted_at)
    values (gen_random_uuid(), ${userId}, ${seed.title ?? ""}, ${sql.json(docOf(text))}, ${text}, ${date},
            ${seed.archived ? sql`now()` : null}, ${seed.deleted ? sql`now()` : null})
    returning id`;
  return row!.id;
}

/** The person's entries, newest day first. */
export async function journalEntriesOf(userId: string) {
  return sql<
    {
      id: string;
      journal_date: string;
      title: string;
      content_text: string;
      deleted_at: Date | null;
      archived_at: Date | null;
    }[]
  >`select id, to_char(journal_date, 'YYYY-MM-DD') as journal_date, title, content_text, deleted_at, archived_at
    from notes where user_id = ${userId} and journal_date is not null order by journal_date desc`;
}

/** A task that was completed at a given instant (the day it belongs to follows the person's own day). */
export async function insertDoneTask(userId: string, title: string, completedAt: string) {
  seedOrder += 1;
  const [row] = await sql<{ id: string }[]>`
    insert into tasks (id, user_id, title, status, priority, completed_at, sort_order)
    values (gen_random_uuid(), ${userId}, ${title}, 'DONE', 'NONE', ${completedAt}::timestamptz, ${seedOrder * 1024})
    returning id`;
  return row!.id;
}

export async function insertDoneTodo(userId: string, title: string, completedAt: string) {
  seedOrder += 1;
  const [row] = await sql<{ id: string }[]>`
    insert into todos (id, user_id, title, is_complete, completed_at, sort_order)
    values (gen_random_uuid(), ${userId}, ${title}, true, ${completedAt}::timestamptz, ${seedOrder * 1024})
    returning id`;
  return row!.id;
}

export async function setTimezone(userId: string, timezone: string) {
  await sql`update user_preferences set timezone = ${timezone} where user_id = ${userId}`;
}

/** Marks a finished task as not done again, as another window would. */
export async function reopenTaskElsewhere(userId: string, title: string) {
  await sql`update tasks set status = 'PLANNED', completed_at = null where user_id = ${userId} and title = ${title}`;
}

// ---- Sticky notes (V3 feature 01 §13) --------------------------------------------------------------------------------

export type StickyRow = {
  id: string;
  title: string;
  description_text: string | null;
  status: string;
  kind: string;
  sticky_canvas_id: string | null;
  sticky_tone: string | null;
  due_date: string | null;
  completed_at: Date | null;
  deleted_at: Date | null;
};

const STICKY_COLUMNS = sql`id, title, description_text, status, kind, sticky_canvas_id, sticky_tone,
  to_char(due_date, 'YYYY-MM-DD') as due_date, completed_at, deleted_at`;

/** The sticky notes of a canvas as tasks (deleted ones included, with `deleted_at`). */
export async function stickiesOf(canvasId: string) {
  return sql<StickyRow[]>`select ${STICKY_COLUMNS} from tasks
    where sticky_canvas_id = ${canvasId} order by sort_order, created_at`;
}

/** A sticky note on a drawing, written straight to the table (it is a task of its own kind). */
export async function insertSticky(
  userId: string,
  canvasId: string,
  seed: { title: string; dueDate?: string; status?: string; completedAt?: string },
) {
  seedOrder += 1;
  const [row] = await sql<{ id: string }[]>`
    insert into tasks (id, user_id, title, status, kind, sticky_canvas_id, due_date, completed_at, sort_order)
    values (gen_random_uuid(), ${userId}, ${seed.title}, ${seed.status ?? "PLANNED"}, 'STICKY', ${canvasId},
            ${seed.dueDate ?? null}, ${seed.completedAt ?? null}, ${seedOrder * 1024})
    returning id`;
  return row!.id;
}

export async function stickyByTitle(userId: string, title: string) {
  const [row] = await sql<StickyRow[]>`select ${STICKY_COLUMNS} from tasks
    where user_id = ${userId} and title = ${title}`;
  return row ?? null;
}

export async function setStickyDue(taskId: string, date: string | null) {
  await sql`update tasks set due_date = ${date} where id = ${taskId}`;
}

// ---- Templates (V3 feature 03) ----

export async function insertTemplate(
  userId: string,
  seed: {
    name: string;
    titlePattern?: string;
    text?: string;
    deleted?: boolean;
    journal?: boolean;
  },
) {
  const text = seed.text ?? "";
  const [row] = await sql<{ id: string }[]>`
    insert into templates (id, user_id, name, title_pattern, content_json, content_text, deleted_at)
    values (gen_random_uuid(), ${userId}, ${seed.name}, ${seed.titlePattern ?? ""}, ${sql.json(docOf(text))}, ${text},
            ${seed.deleted ? sql`now()` : null})
    returning id`;
  if (seed.journal) {
    await sql`update user_preferences set journal_template_id = ${row!.id} where user_id = ${userId}`;
  }
  return row!.id;
}

export async function templatesOf(userId: string) {
  return sql<
    {
      id: string;
      name: string;
      title_pattern: string;
      content_text: string;
      content_json: unknown;
      version: number;
      deleted_at: Date | null;
      starter_key: string | null;
    }[]
  >`select id, name, title_pattern, content_text, content_json, version, deleted_at, starter_key
    from templates where user_id = ${userId} order by created_at`;
}

export async function journalTemplateOf(userId: string) {
  const [row] = await sql<{ id: string | null }[]>`
    select journal_template_id as id from user_preferences where user_id = ${userId}`;
  return row?.id ?? null;
}

/** Saves a template as another window would: the version goes up, so the open page's next save is stale. */
export async function saveTemplateElsewhere(templateId: string, text: string) {
  await sql`update templates set version = version + 1, content_text = ${text} where id = ${templateId}`;
}

/** A grant on a project (V3 feature 04), made directly so a test need not go through the invitation flow. */
export async function grantProject(
  projectId: string,
  ownerId: string,
  granteeId: string,
  role: "EDITOR" | "COMMENTER" | "VIEWER",
) {
  await sql`insert into resource_grants (id, resource_type, resource_id, owner_id, grantee_id, role)
    values (gen_random_uuid(), 'PROJECT', ${projectId}, ${ownerId}, ${granteeId}, ${role})`;
}

/** The mention-email preference (V3 feature 06), read straight from the database. */
export async function emailOnMentionFor(userId: string) {
  const [row] = await sql<{ email_on_mention: boolean }[]>`
    select email_on_mention from user_preferences where user_id = ${userId}`;
  return row?.email_on_mention ?? null;
}

/** The domain events written for a person's workspace, oldest first (V3 feature 07). Types, entity and source only. */
export async function eventsFor(userId: string, type?: string) {
  return sql<
    {
      type: string;
      entity_id: string;
      source: string;
      actor_id: string | null;
      correlation_id: string;
    }[]
  >`select type, entity_id, source, actor_id, correlation_id from domain_events
    where owner_id = ${userId} and (${type ?? null}::text is null or type = ${type ?? null})
    order by seq`;
}

// ---- Automations (V3 feature 08) -------------------------------------------------------------------------------------

/** Makes the event and automation schedules due now, so the next tick runs them without waiting for their cadence. */
export async function makeAutomationSchedulesDue() {
  await sql`update job_schedules set next_run_at = now() where name in ('events.process', 'automation.scan')`;
}

export async function automationRunsFor(userId: string) {
  return sql<
    {
      id: string;
      status: string;
      skip_reason: string | null;
      error_code: string | null;
      summary: string | null;
      automation_version: number;
    }[]
  >`select id, status, skip_reason, error_code, summary, automation_version from automation_runs where user_id = ${userId} order by created_at`;
}

export async function softDeleteProject(projectId: string) {
  await sql`update projects set deleted_at = now() where id = ${projectId}`;
}

/** The memories a person keeps (V3 feature 10), text included, for checking what a click really did. */
export async function memoryRowsOf(userId: string) {
  return sql<{ id: string; text: string; approval_state: string }[]>`
    select id, text, approval_state from memory_items where user_id = ${userId} order by created_at`;
}

/** The memory switches as saved (V3 feature 10): a toggle shows at once, so a test waits for this before leaving the page. */
export async function memoryPrefsOf(userId: string) {
  const [row] = await sql<{ memory_enabled: boolean; suggestions_enabled: boolean }[]>`
    select memory_enabled, suggestions_enabled from memory_preferences where user_id = ${userId}`;
  return row ?? { memory_enabled: false, suggestions_enabled: false };
}

/** A saved automation that you run yourself (V3 feature 11 tests): switched on or off, with one harmless step. */
export async function insertManualAutomation(userId: string, name: string, enabled = true) {
  const [row] = await sql<{ id: string }[]>`
    insert into automations (id, user_id, name, enabled, trigger, conditions, actions)
    values (gen_random_uuid(), ${userId}, ${name}, ${enabled},
            ${sql.json({ type: "manual", config: {} })}, ${sql.json([])},
            ${sql.json([{ type: "notify", config: {}, requireApproval: false }])})
    returning id`;
  return row!.id;
}

export async function automationEnabledOf(id: string) {
  const [row] = await sql<{ enabled: boolean }[]>`select enabled from automations where id = ${id}`;
  return row?.enabled ?? null;
}

/** Brings a waiting account deletion forward, as if its seven days had passed, and makes the sweep due. */
export async function makeDeletionDue(userId: string) {
  await sql`update pending_deletions set execute_after = now() - interval '1 minute' where user_id = ${userId}`;
  await sql`update job_schedules set next_run_at = now() where name = 'account.delete'`;
}
