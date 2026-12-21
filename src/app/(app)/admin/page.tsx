import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ReauthNotice } from "@/components/settings/reauth-notice";
import { FRESH_SESSION_SECONDS } from "@/lib/auth";
import { isSessionFresh } from "@/lib/auth-methods";
import { env } from "@/lib/env";
import { checkReadiness } from "@/lib/observability/health";
import { formatBytes } from "@/lib/storage/policy";
import { requireUser } from "@/lib/session";
import { isOperator } from "@/modules/admin/access";
import { formatCount, formatSeconds, formatUsd, percent } from "@/modules/admin/format";
import { getOperatorStats } from "@/modules/admin/stats";

export const metadata: Metadata = { title: "Operator", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

// The operator page (V3 feature 13 §5): the deployment's health in numbers. Read-only and content-free; see
// `modules/admin/stats.ts` for why nothing here can carry a person's data. Anyone who is not on ADMIN_EMAILS gets the
// same "not found" as a page that does not exist.
export default async function OperatorPage() {
  const user = await requireUser({ redirect: true });
  if (!isOperator(user, env.adminEmails)) notFound();

  if (!isSessionFresh(user.sessionCreatedAt, FRESH_SESSION_SECONDS)) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <ReauthNotice
          message="For your security, sign in again to open the operator page."
          returnTo="/admin"
        />
      </div>
    );
  }

  const [stats, readiness] = await Promise.all([getOperatorStats(), checkReadiness()]);
  const events = stats.events.byStatus;
  const aiCalls = stats.ai.byFeatureLastDay.reduce((n, r) => n + r.calls, 0);

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <h1 className="type-headline-md text-foreground">Operator</h1>
      <p className="mt-1 type-body-sm text-muted-foreground">
        Counts and timings only. Nothing here shows anyone’s notes, tasks, titles, names or emails.
        Updated {new Date(stats.generatedAt).toLocaleTimeString("en-GB")}, at most every 30 seconds.
      </p>

      <Section title="Health">
        <Table
          head={["Check", "State"]}
          rows={Object.entries(readiness.checks).map(([name, ok]) => [name, ok ? "ok" : "failing"])}
        />
        <Line label="Database round trip" value={`${stats.database.pingMs} ms`} />
      </Section>

      <Section title="Jobs and events">
        <Line label="Oldest job waiting" value={formatSeconds(stats.jobs.oldestPendingSeconds)} />
        <Line
          label="Oldest event delivery waiting"
          value={formatSeconds(stats.events.oldestPendingSeconds)}
        />
        <Line label="Event deliveries retrying" value={formatCount(stats.events.retrying)} />
        <Line label="Event deliveries dead" value={formatCount(events.DEAD ?? 0)} />
        <Line
          label="Worker"
          value={
            stats.worker.count === 0
              ? "no worker has reported"
              : `${stats.worker.count} reporting, last ${formatSeconds(stats.worker.heartbeatAgeSeconds)} ago`
          }
        />
        <Table
          head={["Queue", "Status", "Jobs"]}
          rows={stats.jobs.byQueueStatus.map((r) => [r.queue, r.status, formatCount(r.count)])}
        />
      </Section>

      <Section title="Collaboration">
        <Line
          label="Live editing"
          value={
            env.collabEnabled ? (readiness.checks.collab ? "reachable" : "unreachable") : "off"
          }
        />
        <p className="py-2 type-body-sm text-muted-foreground">
          Open documents and connections are on the service’s own metrics endpoint (
          <code>/metrics</code> on its port), because the service is a separate process.
        </p>
      </Section>

      <Section title="Automations and agents (last day)">
        <Table
          head={["Automation runs", "Count"]}
          rows={Object.entries(stats.automations.runsLastDay).map(([k, v]) => [k, formatCount(v)])}
        />
        <Line
          label="Approvals waiting"
          value={`${formatCount(stats.automations.approvalsPending)} (oldest ${formatSeconds(stats.automations.oldestApprovalPendingSeconds)})`}
        />
        <Line
          label="Switched off by the system"
          value={
            Object.entries(stats.automations.disabledByReason)
              .filter(([reason]) => reason !== "USER")
              .map(([reason, n]) => `${reason.toLowerCase().replace("_", " ")}: ${n}`)
              .join(", ") || "none"
          }
        />
        <Table
          head={["Agent runs", "Count"]}
          rows={Object.entries(stats.agents.runsLastDay).map(([k, v]) => [k, formatCount(v)])}
        />
      </Section>

      <Section title="AI (last day)">
        <Line label="Calls" value={formatCount(aiCalls)} />
        <Line label="Estimated cost today" value={formatUsd(stats.ai.costTodayUsd)} />
        <p className="py-2 type-body-sm text-muted-foreground">
          Cost is an estimate from a hand-kept price table dated {stats.ai.pricesAsOf}.{" "}
          {stats.ai.unpricedCallsLastDay > 0
            ? `${formatCount(stats.ai.unpricedCallsLastDay)} calls used a model that is not in the table and add no cost.`
            : null}
        </p>
        <Table
          head={["Feature", "Calls", "Errors", "Tokens in", "Tokens out", "Cost"]}
          rows={stats.ai.byFeatureLastDay.map((r) => [
            r.feature.toLowerCase().replaceAll("_", " "),
            formatCount(r.calls),
            `${formatCount(r.errors)} (${percent(r.errors, r.calls)})`,
            formatCount(r.inputTokens),
            formatCount(r.outputTokens),
            formatUsd(r.costUsd),
          ])}
        />
        <Table
          head={["Heaviest accounts (opaque reference)", "Calls", "Cost"]}
          rows={stats.ai.topAccountsLastDay.map((r) => [
            r.ref,
            formatCount(r.calls),
            formatUsd(r.costUsd),
          ])}
        />
      </Section>

      <Section title="Storage and accounts">
        <Line
          label="Stored files"
          value={
            stats.storage.limitBytes
              ? `${formatBytes(stats.storage.usedBytes)} of ${formatBytes(stats.storage.limitBytes)} (${percent(stats.storage.usedBytes, stats.storage.limitBytes)})`
              : formatBytes(stats.storage.usedBytes)
          }
        />
        <Line label="Accounts" value={formatCount(stats.accounts.total)} />
        <Line label="Active in 7 days" value={formatCount(stats.accounts.active7)} />
        <Line label="Active in 30 days" value={formatCount(stats.accounts.active30)} />
        <Line label="Deletions scheduled" value={formatCount(stats.accounts.pendingDeletions)} />
      </Section>

      <Section title="Build">
        <Line label="Version" value={stats.build.version} />
        <Line label="Git commit" value={stats.build.gitSha} />
        <Line
          label="Migrations applied"
          value={
            stats.build.migrationsApplied === null
              ? "unknown"
              : String(stats.build.migrationsApplied)
          }
        />
      </Section>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="mb-2 type-headline-sm text-foreground">{title}</h2>
      {children}
    </section>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border py-2">
      <span className="type-body-md text-foreground">{label}</span>
      <span className="type-body-md text-muted-foreground tabular-nums">{value}</span>
    </div>
  );
}

function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  if (rows.length === 0) return null;
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full text-left type-body-sm">
        <thead>
          <tr className="border-b border-border text-muted-foreground">
            {head.map((h) => (
              <th key={h} scope="col" className="py-1.5 pr-4 font-semibold">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells) => (
            <tr key={cells.join("|")} className="border-b border-border">
              {cells.map((cell, i) => (
                <td key={i} className="py-1.5 pr-4 text-foreground tabular-nums">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
