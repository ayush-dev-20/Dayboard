import type { Metadata } from "next";
import Link from "next/link";
import { AgentPanel } from "@/components/agents/agent-panel";
import { AssistantPage } from "@/components/assistant/assistant-page";
import { PageContainer } from "@/components/layout/page-container";
import { PageHeader } from "@/components/layout/page-header";
import { env } from "@/lib/env";
import { getPreferences } from "@/lib/preferences";
import { requireUser } from "@/lib/session";
import { cn } from "@/lib/utils";
import { idSchema } from "@/lib/validations/tasks";
import { getRunSnapshot, listRuns } from "@/modules/agents/queries";

export const metadata: Metadata = { title: "Assistant" };

const TABS = [
  { key: "chat", label: "Chat", href: "/assistant" },
  { key: "run", label: "Do this for me", href: "/assistant?mode=run" },
] as const;

// The workspace assistant (V2 feature 11 §6) and, beside the chat, "Do this for me" (V3 feature 09 §6): a goal that is worked
// through in steps and ends in a proposal the person approves. With AI off, or no key on the server, there is nothing to show here:
// the page says so and points at Settings instead of a dead chat box.
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string; run?: string; goal?: string }>;
}) {
  const user = await requireUser({ redirect: true });
  const prefs = await getPreferences(user.id);
  const available = env.aiAvailable && prefs.aiEnabled;
  const agentAvailable = available && env.agentEnabled && prefs.agentEnabled;
  const params = await searchParams;
  const mode = agentAvailable && params.mode === "run" ? "run" : "chat";

  const runId = mode === "run" && idSchema.safeParse(params.run).success ? params.run! : null;
  const [runs, snapshot] =
    mode === "run"
      ? await Promise.all([listRuns(user.id), runId ? getRunSnapshot(user.id, runId) : null])
      : [[], null];

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Assistant"
        description={
          mode === "run"
            ? "Give it a goal. It works through your notes and tasks, then proposes changes for you to approve."
            : "Ask about your notes, tasks and projects. Stored on this device only."
        }
        sticky={false}
      />
      {!available ? (
        <p role="status" className="mt-6 type-body-md text-muted-foreground">
          The assistant is turned off. You can turn AI on in{" "}
          <Link href="/settings/ai" className="text-primary underline">
            Settings
          </Link>
          .
        </p>
      ) : (
        <>
          {agentAvailable ? (
            <nav aria-label="Assistant modes" className="mb-5 flex gap-5 border-b border-border">
              {TABS.map((tab) => {
                const active = tab.key === mode;
                return (
                  <Link
                    key={tab.key}
                    href={tab.href}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "-mb-px flex h-11 items-center border-b-2 type-body-md whitespace-nowrap md:h-9",
                      active
                        ? "border-primary font-semibold text-foreground"
                        : "border-transparent text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {tab.label}
                  </Link>
                );
              })}
            </nav>
          ) : null}
          {mode === "run" ? (
            <AgentPanel
              runs={runs}
              runId={runId}
              initial={snapshot}
              prefill={(params.goal ?? "").slice(0, 1000)}
            />
          ) : (
            <AssistantPage />
          )}
        </>
      )}
    </PageContainer>
  );
}
