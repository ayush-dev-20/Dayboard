import type { Metadata } from "next";
import { AiSettings } from "@/components/settings/ai-settings";
import { SemanticSearchSettings } from "@/components/settings/semantic-search-settings";
import { SettingsSection } from "@/components/settings/settings-ui";
import { VoiceSettings } from "@/components/settings/voice-settings";
import { isTranscriptionAvailable } from "@/lib/ai";
import { countToday, getLimits } from "@/lib/ai/usage";
import { env } from "@/lib/env";
import { getPreferences } from "@/lib/preferences";
import { indexStatus } from "@/lib/search/semantic/status";
import { requireUser } from "@/lib/session";

export const metadata: Metadata = { title: "AI assistant" };

export default async function AiSettingsPage() {
  const user = await requireUser({ redirect: true });
  const {
    aiEnabled,
    assistantLauncher,
    timezone,
    voiceCaptureEnabled,
    agentEnabled,
    agentAutoReversible,
  } = await getPreferences(user.id);
  const used = await countToday(user.id, timezone);
  const semantic = await indexStatus(user.id);

  return (
    <SettingsSection title="AI assistant">
      <AiSettings
        initialEnabled={aiEnabled}
        initialLauncher={assistantLauncher}
        available={env.aiAvailable}
        provider={env.aiProvider}
        used={used}
        limit={getLimits().perDay}
        initialAgent={agentEnabled}
        initialAutoReversible={agentAutoReversible}
        agentAvailable={env.agentEnabled}
      />
      <SemanticSearchSettings
        initial={semantic}
        aiEnabled={aiEnabled}
        providerName={env.aiProvider === "gemini" ? "Google (Gemini)" : "the AI provider"}
      />
      {env.storageAvailable && isTranscriptionAvailable() ? (
        <VoiceSettings
          initialEnabled={voiceCaptureEnabled}
          aiEnabled={aiEnabled}
          providerName={env.aiProvider === "gemini" ? "Google (Gemini)" : "the AI provider"}
          freeTier={env.aiProvider === "gemini"}
        />
      ) : null}
    </SettingsSection>
  );
}
