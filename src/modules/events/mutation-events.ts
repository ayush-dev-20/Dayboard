import type { EventType } from "./catalogue";

// Which events each mutation must write (V3 feature 07 §4). The registry is data, not behaviour: `tests/integration/events.test.ts`
// calls every entry against the real database and asserts that exactly these events exist afterwards (and none for the "no
// change" rows), so a mutation that stops emitting, or starts emitting something else, fails a test. A new emitting mutation
// is added here first.

export const MUTATION_EVENTS = {
  "tasks.createTask": ["task.created"],
  "tasks.createTasksBatch": ["task.created", "task.created"],
  "tasks.updateTask.dueDate": ["task.due_changed"],
  "tasks.updateTask.title": [],
  "tasks.completeTask": ["task.status_changed", "task.completed"],
  "tasks.completeTask.recurring": ["task.created", "task.status_changed", "task.completed"],
  "tasks.completeTask.alreadyDone": [],
  "tasks.undoCompleteTask": ["task.status_changed", "task.reopened"],
  "tasks.setTaskStatus": ["task.status_changed"],
  "tasks.setTaskStatus.unchanged": [],
  "tasks.uncompleteTask": ["task.status_changed", "task.reopened"],
  "todos.setTodoComplete": ["todo.completed"],
  "todos.setTodoComplete.untick": [],
  "notes.createNote": ["note.created"],
  "notes.saveNoteContent": ["note.updated"],
  "notes.saveNoteTitle": ["note.updated"],
  "notes.projectNoteFromLive": ["note.updated"],
  "note-tree.createSubNote": ["note.created"],
  "templates.createNoteFromTemplate": ["note.created"],
  "journal.createJournalEntry": ["journal.entry_created"],
  "projects.createProject": ["project.created"],
  "sharing.acceptInvitation.project": ["project.shared"],
  "comments.createThread": ["comment.created"],
  "comments.replyToThread": ["comment.created"],
  "calendar.connectAccount": ["calendar.connected"],
} as const satisfies Record<string, readonly EventType[]>;

export type MutationKey = keyof typeof MUTATION_EVENTS;
