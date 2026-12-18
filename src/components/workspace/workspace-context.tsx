"use client";

import { createContext, useContext } from "react";
import type { JournalSidebarEntry } from "@/lib/journal/dto";
import type { NoteTreeRow } from "@/lib/notes/dto";
import type { ProjectRef } from "@/lib/projects/dto";
import type { TagDTO } from "@/lib/tags";

// The person's projects and tags, loaded once by the app layout so every picker and filter can
// list them without its own request. Changes refresh the layout (the actions revalidate it).
export type WorkspaceValue = {
  /** The signed-in person: keys this browser's stored assistant conversations. */
  userId: string;
  projects: ProjectRef[];
  tags: TagDTO[];
  /** The small numbers beside Today and Inbox in the sidebar, and the reminders waiting in the app. */
  counts: { today: number; inbox: number; reminders: number };
  /** AI is configured and the person has it switched on. When false, no AI surface renders. */
  aiEnabled: boolean;
  /** Show the floating chat button (feature 11 §6A). Off hides only the button. */
  assistantLauncher: boolean;
  /** "Do this for me" runs are available to this person (V3 feature 09): AI is on and so are agent runs. */
  agentEnabled: boolean;
  /** V3 feature 10: the person turned memory on ("Remember this" is offered). */
  memoryEnabled: boolean;
  /** …and the person allowed "Suggest memories from this note". */
  memorySuggestions: boolean;
  /** File storage is configured: attachments, image and file blocks are shown (feature 09). */
  filesEnabled: boolean;
  /** Voice capture is on: storage, a provider that takes audio, AI and the person's switch (feature 13). */
  voiceEnabled: boolean;
  /** The latest canvases under Canvases in the sidebar (V3 feature 01): five at most, newest first. */
  canvases: { id: string; title: string; emoji: string | null; kind: "DRAWING" | "BOARD" }[];
  /** The latest journal entries under Journal in the sidebar (V3 feature 02): five at most, newest day first. */
  journalEntries: JournalSidebarEntry[];
  /** The notes under Notes in the sidebar: the first 50 top-level notes and what is under them. */
  noteTree: { rows: NoteTreeRow[]; rootTotal: number };
  /** Items shared with the person plus invitations waiting (V3 feature 04). Shared with me shows only when above 0. */
  sharedCount: number;
  /** Invitations waiting for the person: the number beside Shared in the sidebar. */
  pendingInvitations: number;
  /** V3 feature 11: what the command menu may offer. Availability only; the server still decides. */
  commandFeatures: { sharing: boolean; mcp: boolean; calendar: boolean };
  /** Automation steps waiting for the person's approval: the count beside "Review approvals" in the command menu. */
  pendingApprovals: number;
};

const WorkspaceContext = createContext<WorkspaceValue>({
  userId: "",
  projects: [],
  tags: [],
  counts: { today: 0, inbox: 0, reminders: 0 },
  aiEnabled: false,
  assistantLauncher: true,
  agentEnabled: false,
  memoryEnabled: false,
  memorySuggestions: false,
  filesEnabled: false,
  voiceEnabled: false,
  canvases: [],
  journalEntries: [],
  noteTree: { rows: [], rootTotal: 0 },
  sharedCount: 0,
  pendingInvitations: 0,
  commandFeatures: { sharing: false, mcp: false, calendar: false },
  pendingApprovals: 0,
});

export function WorkspaceProvider({
  value,
  children,
}: {
  value: WorkspaceValue;
  children: React.ReactNode;
}) {
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceValue {
  return useContext(WorkspaceContext);
}
