import type { Metadata } from "next";
import { headers } from "next/headers";
import { storageUsage } from "@/db/queries/attachments";
import { StorageSection } from "@/components/settings/storage-section";
import { AiSummarySection } from "@/components/account/ai-summary";
import {
  DevicesSection,
  type DeviceRow,
  type UnknownRow,
} from "@/components/account/devices-section";
import { ExportRow, type ExportState } from "@/components/account/export-row";
import { SecurityActivity } from "@/components/account/security-activity";
import { DeleteAccount } from "@/components/settings/delete-account";
import { ProfileSection } from "@/components/settings/profile-section";
import { MentionEmailSetting } from "@/components/settings/mention-email-setting";
import { SettingsSection } from "@/components/settings/settings-ui";
import { SignInMethods } from "@/components/settings/sign-in-methods";
import { auth } from "@/lib/auth";
import { describeActivity, formatShortDate } from "@/lib/dates/relative";
import { env } from "@/lib/env";
import { formatBytes } from "@/lib/storage/policy";
import { enabledOAuthProviders, firstParam, type SearchParams } from "@/lib/oauth-providers";
import { getPreferences } from "@/lib/preferences";
import { requireUser } from "@/lib/session";
import { listDevices } from "@/modules/account/devices";
import { latestExport } from "@/modules/account/export";
import { listSecurityEvents } from "@/modules/account/security";
import { getAiSummary } from "@/modules/account/summary";

export const metadata: Metadata = { title: "Account" };

export default async function AccountSettingsPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const user = await requireUser({ redirect: true });
  const requestHeaders = await headers();
  const reopenDelete = firstParam((await searchParams).delete) === "1";

  const [accounts, usage, preferences, deviceList, events, latest, ai] = await Promise.all([
    auth.api.listUserAccounts({ headers: requestHeaders }),
    storageUsage(user.id),
    getPreferences(user.id),
    listDevices(user.id, user.sessionId),
    listSecurityEvents(user.id),
    latestExport(user.id),
    getAiSummary(user.id),
  ]);

  const now = new Date();
  const providerDate = (providerId: string) => {
    const account = accounts.find((a) => a.providerId === providerId);
    return account ? formatShortDate(new Date(account.createdAt), now) : null;
  };

  const linked = {
    ...(providerDate("google") && { google: providerDate("google")! }),
    ...(providerDate("github") && { github: providerDate("github")! }),
  };

  // Session tokens and raw user-agents stay on the server: only labels and preformatted times go out.
  const stamp = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: preferences.timezone,
  });
  const devices: DeviceRow[] = deviceList.devices.map((d) => ({
    id: d.id,
    name: d.name,
    detail: `${d.platform} · ${d.current ? "Active now" : `Last seen ${describeActivity(d.lastSeenAt, now)}`}`,
    current: d.current,
    sessionCount: d.sessionCount,
    notifications: d.notifications,
  }));
  const unknown: UnknownRow[] = deviceList.unknown.map((u) => ({
    sessionId: u.sessionId,
    label: u.label,
    detail: describeActivity(u.updatedAt, now),
    current: u.current,
  }));
  const activity = events.map((e) => ({
    id: e.id,
    kind: e.kind,
    detail: [stamp.format(e.createdAt), e.deviceLabel, e.ipPrefix].filter(Boolean).join(" · "),
  }));
  const exportState: ExportState | null = latest
    ? {
        id: latest.id,
        status: latest.status,
        size: latest.sizeBytes === null ? null : formatBytes(latest.sizeBytes),
        until: latest.expiresAt ? stamp.format(new Date(latest.expiresAt)) : null,
        recent: now.getTime() - new Date(latest.requestedAt).getTime() < 24 * 60 * 60 * 1000,
      }
    : null;

  const hasPassword = accounts.some((a) => a.providerId === "credential");
  const linkedProviders = (["google", "github"] as const).filter((p) => p in linked);

  return (
    <>
      <SettingsSection title="Profile">
        <ProfileSection name={user.name} email={user.email} emailVerified={user.emailVerified} />
      </SettingsSection>

      <SettingsSection title="Sign-in methods">
        <SignInMethods
          email={user.email}
          passwordSetOn={hasPassword ? providerDate("credential") : null}
          linked={linked}
          available={enabledOAuthProviders()}
        />
      </SettingsSection>

      <SettingsSection title="Notifications by email">
        <MentionEmailSetting initial={preferences.emailOnMention} />
      </SettingsSection>

      {usage.available ? (
        <SettingsSection title="Storage">
          <StorageSection usage={usage} />
        </SettingsSection>
      ) : null}

      <SettingsSection title="Devices">
        <DevicesSection devices={devices} unknown={unknown} />
      </SettingsSection>

      <SettingsSection title="Recent security activity">
        <SecurityActivity events={activity} />
      </SettingsSection>

      <SettingsSection title="Your data">
        <ExportRow latest={exportState} available={env.storageAvailable} />
        <DeleteAccount
          email={user.email}
          hasPassword={hasPassword}
          linkedProviders={[...linkedProviders]}
          defaultOpen={reopenDelete}
        />
      </SettingsSection>

      <SettingsSection title="AI">
        <AiSummarySection summary={ai} />
      </SettingsSection>
    </>
  );
}
