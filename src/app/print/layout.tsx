import { WorkspaceProvider } from "@/components/workspace/workspace-context";
import { env } from "@/lib/env";
import { requireUser } from "@/lib/session";

// Printable pages (a note exported as PDF): the page alone, with none of the app's navigation. The editor that draws the
// note reads two things from the workspace, so they are given here and the rest is empty.
export default async function PrintLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser({ redirect: true });
  return (
    <WorkspaceProvider
      value={{
        userId: user.id,
        projects: [],
        tags: [],
        counts: { today: 0, inbox: 0, reminders: 0 },
        aiEnabled: false,
        assistantLauncher: false,
        agentEnabled: false,
        memoryEnabled: false,
        memorySuggestions: false,
        filesEnabled: env.storageAvailable,
        voiceEnabled: false,
        canvases: [],
        journalEntries: [],
        noteTree: { rows: [], rootTotal: 0 },
        sharedCount: 0,
        pendingInvitations: 0,
        commandFeatures: { sharing: false, mcp: false, calendar: false },
        pendingApprovals: 0,
      }}
    >
      {children}
    </WorkspaceProvider>
  );
}
