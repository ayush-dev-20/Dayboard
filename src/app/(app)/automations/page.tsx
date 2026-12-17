import type { Metadata } from "next";
import Link from "next/link";
import { ApprovalsList } from "@/components/automations/approvals-list";
import { AutomationList } from "@/components/automations/automation-list";
import { NewAutomationButton } from "@/components/automations/new-automation-button";
import { RunsList } from "@/components/automations/runs-list";
import { EmptyState } from "@/components/layout/empty-state";
import { PageContainer } from "@/components/layout/page-container";
import { PageHeader } from "@/components/layout/page-header";
import { getDayPrefs } from "@/lib/preferences";
import { requireUser } from "@/lib/session";
import { planViewsFor } from "@/modules/agents/queries";
import { cn } from "@/lib/utils";
import {
  countPendingApprovals,
  listApprovals,
  listAutomations,
  listRuns,
} from "@/modules/automations/queries";

export const metadata: Metadata = { title: "Automations" };

const TABS = [
  { key: "automations", label: "Automations" },
  { key: "activity", label: "Activity" },
  { key: "approvals", label: "Approvals" },
] as const;

// The Automations page (V3 feature 08 §7): three tabs, each a plain link so the page works without a script and the address
// says which one is open. Approvals carries a count.
export default async function AutomationsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const user = await requireUser({ redirect: true });
  const { tab: raw } = await searchParams;
  const tab = TABS.find((t) => t.key === raw)?.key ?? "automations";
  const [prefs, pending] = await Promise.all([
    getDayPrefs(user.id),
    countPendingApprovals(user.id),
  ]);
  const now = new Date();
  const nowMs = now.getTime();

  return (
    <PageContainer>
      <PageHeader title="Automations" description="When something happens, do something for you.">
        <NewAutomationButton />
      </PageHeader>
      <nav aria-label="Automations sections" className="mb-5 flex gap-5 border-b border-border">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={t.key === "automations" ? "/automations" : `/automations?tab=${t.key}`}
            aria-current={t.key === tab ? "page" : undefined}
            className={cn(
              "type-label-lg -mb-px inline-flex h-11 items-center border-b-2 md:h-9",
              t.key === tab
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
            {t.key === "approvals" && pending > 0 ? (
              <span className="ml-1.5 type-label-md">({pending})</span>
            ) : null}
          </Link>
        ))}
      </nav>
      {tab === "automations" ? <AutomationsTab userId={user.id} /> : null}
      {tab === "activity" ? (
        <ActivityTab userId={user.id} timeZone={prefs.timezone} nowMs={nowMs} />
      ) : null}
      {tab === "approvals" ? (
        <ApprovalsTab userId={user.id} nowMs={nowMs} timeZone={prefs.timezone} />
      ) : null}
    </PageContainer>
  );
}

async function ApprovalsTab({
  userId,
  nowMs,
  timeZone,
}: {
  userId: string;
  nowMs: number;
  timeZone: string;
}) {
  const items = await listApprovals(userId, "PENDING");
  // An agent's plan is shown as its own card, with the rows to review (V3 feature 09 §6).
  const plans = await planViewsFor(
    userId,
    items.filter((i) => i.requesterType === "AGENT").map((i) => i.id),
  );
  return <ApprovalsList items={items} plans={plans} nowMs={nowMs} timeZone={timeZone} />;
}

async function AutomationsTab({ userId }: { userId: string }) {
  const items = await listAutomations(userId);
  if (items.length === 0) {
    return (
      <EmptyState
        title="Automations do the small repeating things for you."
        description="Choose what starts it, what has to be true, and what happens. You read a plain sentence and test it before it is turned on."
      >
        <NewAutomationButton example variant="secondary" />
        <NewAutomationButton />
      </EmptyState>
    );
  }
  return <AutomationList items={items} />;
}

async function ActivityTab({
  userId,
  timeZone,
  nowMs,
}: {
  userId: string;
  timeZone: string;
  nowMs: number;
}) {
  const { items, nextBefore } = await listRuns(userId);
  return <RunsList initial={items} initialNext={nextBefore} timeZone={timeZone} nowMs={nowMs} />;
}
