import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ConnectionsSettings } from "@/components/settings/connections-settings";
import { SettingsSection } from "@/components/settings/settings-ui";
import { env } from "@/lib/env";
import { getPreferences } from "@/lib/preferences";
import { requireUser } from "@/lib/session";
import { GRANTABLE_SCOPES, listTokens, SCOPE_TEXT } from "@/modules/agents/mcp/tokens";
import { DEFAULT_SCOPES } from "@/modules/agents/mcp/tokens";

export const metadata: Metadata = { title: "Connections" };

const SENSITIVE = new Set(["journal:read", "calendar:read", "memories:read"]);

export default async function ConnectionsPage() {
  if (!env.mcpEnabled) notFound();
  const user = await requireUser({ redirect: true });
  const [{ mcpEnabled }, tokens] = await Promise.all([
    getPreferences(user.id),
    listTokens(user.id),
  ]);
  const origin = env.NEXT_PUBLIC_APP_URL;

  return (
    <SettingsSection title="Connections">
      <ConnectionsSettings
        initialEnabled={mcpEnabled}
        tokens={tokens.map((t) => ({
          id: t.id,
          name: t.name,
          prefix: t.prefix,
          scopes: t.scopes,
          lastUsedAt: t.lastUsedAt,
          expiresAt: t.expiresAt,
          status: t.status,
        }))}
        scopes={GRANTABLE_SCOPES.map((id) => ({
          id,
          label: SCOPE_TEXT[id],
          sensitive: SENSITIVE.has(id),
          defaultOn: (DEFAULT_SCOPES as string[]).includes(id),
        }))}
        endpoint={`${origin.replace(/\/$/, "")}/api/mcp`}
      />
    </SettingsSection>
  );
}
