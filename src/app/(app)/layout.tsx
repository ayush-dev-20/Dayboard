import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { DeletionBanner } from "@/components/account/deletion-banner";
import { DeviceRegistrar } from "@/components/account/device-registrar";
import { AppShell } from "@/components/layout/app-shell";
import { ThemeSync } from "@/components/layout/theme-sync";
import { SessionHint } from "@/components/layout/session-hint";
import { PushHeartbeat } from "@/components/notifications/push-heartbeat";
import { WorkspaceProvider } from "@/components/workspace/workspace-context";
import { listProjectRefs } from "@/db/queries/projects";
import { latestCanvases } from "@/db/queries/canvases";
import { listSidebarEntries } from "@/db/queries/journal";
import { getNavCounts } from "@/db/queries/nav-counts";
import { getNoteTree } from "@/db/queries/note-tree";
import { listTags } from "@/db/queries/tags";
import { env } from "@/lib/env";
import { getPreferences } from "@/lib/preferences";
import { safeNextPath } from "@/lib/redirects";
import { SIDEBAR_COOKIE } from "@/components/layout/sidebar-state";
import { requireUser } from "@/lib/session";
import { listSharedByMe, listSharedWithMe } from "@/modules/sharing/service";
import { getMemoryPrefs } from "@/modules/memory/service";
import { getPendingDeletion } from "@/modules/account/deletion";
import { countPendingApprovals } from "@/modules/automations/queries";
import { voiceEnabledFor } from "@/lib/voice/availability";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser({ redirect: true });
  const preferences = await getPreferences(user.id);

  if (!preferences.onboardedAt) {
    const next = safeNextPath((await headers()).get("x-next-path"));
    redirect(next === "/today" ? "/onboarding" : `/onboarding?next=${encodeURIComponent(next)}`);
  }

  const sidebarCollapsed = (await cookies()).get(SIDEBAR_COOKIE)?.value === "1";
  const [
    projects,
    tags,
    counts,
    noteTree,
    canvases,
    journalEntries,
    shared,
    sharedByMe,
    memory,
    pendingApprovals,
    deletion,
  ] = await Promise.all([
    listProjectRefs(user.id),
    listTags(user.id),
    getNavCounts(user.id, {
      timezone: preferences.timezone,
      startOfDay: preferences.startOfDay.slice(0, 5),
    }),
    getNoteTree(user.id),
    latestCanvases(user.id, 5),
    listSidebarEntries(user.id),
    listSharedWithMe(user.id),
    listSharedByMe(user.id),
    getMemoryPrefs(user.id),
    countPendingApprovals(user.id),
    getPendingDeletion(user.id),
  ]);

  return (
    <WorkspaceProvider
      value={{
        userId: user.id,
        projects,
        tags,
        counts,
        aiEnabled: env.aiAvailable && preferences.aiEnabled,
        assistantLauncher: preferences.assistantLauncher,
        agentEnabled:
          env.aiAvailable && env.agentEnabled && preferences.aiEnabled && preferences.agentEnabled,
        memoryEnabled: env.aiAvailable && preferences.aiEnabled && memory.memoryEnabled,
        memorySuggestions:
          env.aiAvailable &&
          preferences.aiEnabled &&
          memory.memoryEnabled &&
          memory.suggestionsEnabled,
        filesEnabled: env.storageAvailable,
        voiceEnabled: voiceEnabledFor(preferences),
        noteTree,
        canvases,
        journalEntries,
        sharedCount: shared.items.length + shared.invitations.length + sharedByMe.length,
        pendingInvitations: shared.invitations.length,
        commandFeatures: {
          sharing: env.sharingEnabled,
          mcp: env.mcpEnabled,
          calendar: env.calendarAvailable,
        },
        pendingApprovals,
      }}
    >
      <PushHeartbeat />
      <SessionHint userId={user.id} expiresAt={user.sessionExpiresAt.toISOString()} />
      <DeviceRegistrar sessionKey={user.sessionCreatedAt.toISOString()} />
      <AppShell
        name={user.name}
        email={user.email}
        sidebarCollapsed={sidebarCollapsed}
        notice={
          deletion ? (
            <DeletionBanner
              date={new Intl.DateTimeFormat("en-GB", {
                dateStyle: "long",
                timeZone: preferences.timezone,
              }).format(new Date(deletion.executeAfter))}
            />
          ) : null
        }
      >
        <ThemeSync theme={preferences.theme} />
        {children}
      </AppShell>
    </WorkspaceProvider>
  );
}
