import type { Metadata } from "next";
import { MemorySettings } from "@/components/settings/memory-settings";
import { SettingsSection } from "@/components/settings/settings-ui";
import { env } from "@/lib/env";
import { getPreferences } from "@/lib/preferences";
import { requireUser } from "@/lib/session";
import { getMemoryPrefs, listMemories } from "@/modules/memory/service";

export const metadata: Metadata = { title: "Memory" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function MemorySettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ ids?: string }>;
}) {
  const user = await requireUser({ redirect: true });
  const nowMs = new Date().getTime();
  const { ids } = await searchParams;
  const [prefs, general, memories] = await Promise.all([
    getMemoryPrefs(user.id),
    getPreferences(user.id),
    listMemories(user.id),
  ]);
  // The entries an answer used ("Used 3 memories" links here); only ids that look like ids.
  const used = (ids ?? "")
    .split(",")
    .filter((id) => UUID.test(id))
    .slice(0, 20);

  return (
    <SettingsSection title="Memory">
      <MemorySettings
        prefs={prefs}
        memories={memories}
        aiOn={env.aiAvailable && general.aiEnabled}
        timeZone={general.timezone}
        nowMs={nowMs}
        highlightIds={used}
      />
    </SettingsSection>
  );
}
