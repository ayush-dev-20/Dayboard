import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { AutomationBuilder } from "@/components/automations/automation-builder";
import { RunsList } from "@/components/automations/runs-list";
import { PageContainer } from "@/components/layout/page-container";
import { PageHeader } from "@/components/layout/page-header";
import { AppError } from "@/lib/errors";
import { getDayPrefs } from "@/lib/preferences";
import { requireUser } from "@/lib/session";
import { builderChoices, getAutomation, listRuns } from "@/modules/automations/queries";

export const metadata: Metadata = { title: "Automation" };

// One automation (V3 feature 08 §7): the builder, then its own run history beneath.
export default async function AutomationPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser({ redirect: true });
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const automation = await getAutomation(user.id, id).catch((error) => {
    if (error instanceof AppError && error.code === "NOT_FOUND") notFound();
    throw error;
  });
  const [choices, runs, prefs] = await Promise.all([
    builderChoices(user.id),
    listRuns(user.id, { automationId: id }),
    getDayPrefs(user.id),
  ]);
  const now = new Date();
  const nowMs = now.getTime();

  return (
    <PageContainer>
      <Link
        href="/automations"
        className="mb-2 inline-flex items-center gap-1 type-label-md text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="size-4" strokeWidth={1.5} aria-hidden /> Automations
      </Link>
      <PageHeader title={automation.name} sticky={false} />
      {automation.definition ? (
        <AutomationBuilder
          automation={{ ...automation, definition: automation.definition }}
          choices={choices}
        />
      ) : (
        <p className="type-body-md">{automation.sentence}</p>
      )}
      <section aria-labelledby="history-heading" className="mt-10 border-t border-border pt-5">
        <h2 id="history-heading" className="mb-3 type-headline-sm">
          Run history
        </h2>
        <RunsList
          initial={runs.items}
          initialNext={runs.nextBefore}
          timeZone={prefs.timezone}
          nowMs={nowMs}
          automationId={id}
        />
      </section>
    </PageContainer>
  );
}
