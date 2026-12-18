import "server-only";
import { and, asc, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db/client";
import {
  approvalRequests,
  automationRunSteps,
  automationRuns,
  automations,
  notes,
  projects,
  tags,
  tasks,
  templates,
  type Automation,
  type AutomationRun,
} from "@/db/schema";
import { AppError } from "@/lib/errors";
import { loadLabels } from "./data";
import {
  ACTION_LABELS,
  CONDITION_LABELS,
  describeAction,
  describeAutomation,
  describeCondition,
  normalizeDefinition,
  type ActionType,
  type ConditionType,
  type Labels,
  type StoredDefinition,
  type TriggerType,
} from "./definitions";
import { DISABLED_MESSAGES, errorMessage, skipMessage } from "./messages";

// What the pages read (V3 feature 08 §6). Every query is scoped to the signed-in owner. Names are loaded fresh; nothing here
// reads a title out of an event or a run, because they hold none.

export type AutomationListItem = {
  id: string;
  name: string;
  enabled: boolean;
  disabledReason: string | null;
  disabledMessage: string | null;
  version: number;
  previewed: boolean;
  triggerType: TriggerType;
  sentence: string;
  valid: boolean;
  lastRunAt: string | null;
  lastRun: { status: string; message: string | null } | null;
  pendingApprovals: number;
};

export type AutomationDetail = AutomationListItem & { definition: StoredDefinition | null };

const lastMessage = (r: {
  status: string;
  skipReason: string | null;
  errorCode: string | null;
  summary: string | null;
}) =>
  r.status === "FAILED"
    ? errorMessage(r.errorCode)
    : r.status === "SKIPPED" || r.status === "CANCELLED"
      ? skipMessage(r.skipReason)
      : r.summary;

function toItem(
  a: Automation,
  labels: Labels,
  last:
    | {
        status: string;
        skipReason: string | null;
        errorCode: string | null;
        summary: string | null;
      }
    | undefined,
  pending: number,
): AutomationListItem & { definition: StoredDefinition | null } {
  const parsed = normalizeDefinition({
    trigger: a.trigger,
    conditions: a.conditions,
    actions: a.actions,
  });
  return {
    id: a.id,
    name: a.name,
    enabled: a.enabled,
    disabledReason: a.disabledReason,
    disabledMessage:
      !a.enabled && a.disabledReason ? (DISABLED_MESSAGES[a.disabledReason] ?? null) : null,
    version: a.version,
    previewed: a.previewedVersion === a.version,
    triggerType: a.trigger.type as TriggerType,
    sentence: parsed.ok
      ? describeAutomation(parsed.value, labels)
      : "This automation is not valid. Open it to fix it.",
    valid: parsed.ok,
    lastRunAt: a.lastRunAt?.toISOString() ?? null,
    lastRun: last ? { status: last.status, message: lastMessage(last) } : null,
    pendingApprovals: pending,
    definition: parsed.ok ? parsed.value : null,
  };
}

async function lastRuns(ids: string[]) {
  if (ids.length === 0) return new Map<string, AutomationRun>();
  const rows = await db
    .selectDistinctOn([automationRuns.automationId])
    .from(automationRuns)
    .where(
      and(inArray(automationRuns.automationId, ids), sql`${automationRuns.status} <> 'SKIPPED'`),
    )
    .orderBy(automationRuns.automationId, desc(automationRuns.createdAt));
  return new Map(rows.map((r) => [r.automationId, r]));
}

async function pendingByAutomation(userId: string) {
  const rows = await db
    .select({ automationId: automationRuns.automationId, n: sql<number>`count(*)::int` })
    .from(approvalRequests)
    .innerJoin(automationRuns, eq(automationRuns.id, approvalRequests.requesterId))
    .where(
      and(
        eq(approvalRequests.userId, userId),
        eq(approvalRequests.status, "PENDING"),
        eq(approvalRequests.requesterType, "AUTOMATION"),
      ),
    )
    .groupBy(automationRuns.automationId);
  return new Map(rows.map((r) => [r.automationId, r.n]));
}

export async function listAutomations(userId: string): Promise<AutomationListItem[]> {
  const rows = await db
    .select()
    .from(automations)
    .where(and(eq(automations.userId, userId), isNull(automations.deletedAt)))
    .orderBy(desc(automations.createdAt));
  const defs = rows.map((a) => ({ conditions: a.conditions, actions: a.actions })) as Parameters<
    typeof loadLabels
  >[1];
  const [labels, last, pending] = await Promise.all([
    loadLabels(userId, defs as never),
    lastRuns(rows.map((a) => a.id)),
    pendingByAutomation(userId),
  ]);
  return rows.map((a) => {
    const { definition: _definition, ...item } = toItem(
      a,
      labels,
      last.get(a.id),
      pending.get(a.id) ?? 0,
    );
    void _definition;
    return item;
  });
}

export type AutomationPick = { id: string; name: string; sentence: string };

/** Up to 20 of the person's automations for a command-menu picker: the ones that can be run, turned on, or turned off. */
export async function listAutomationPicks(
  userId: string,
  kind: "run" | "enable" | "disable",
): Promise<AutomationPick[]> {
  const items = await listAutomations(userId);
  return items
    .filter((a) =>
      kind === "run"
        ? a.enabled && a.triggerType === "manual"
        : kind === "enable"
          ? !a.enabled
          : a.enabled,
    )
    .slice(0, 20)
    .map((a) => ({ id: a.id, name: a.name, sentence: a.sentence }));
}

export async function getAutomation(userId: string, id: string): Promise<AutomationDetail> {
  const [a] = await db
    .select()
    .from(automations)
    .where(
      and(eq(automations.id, id), eq(automations.userId, userId), isNull(automations.deletedAt)),
    )
    .limit(1);
  if (!a) throw new AppError("NOT_FOUND");
  const [labels, last, pending] = await Promise.all([
    loadLabels(userId, { conditions: a.conditions, actions: a.actions } as never),
    lastRuns([a.id]),
    pendingByAutomation(userId),
  ]);
  return toItem(a, labels, last.get(a.id), pending.get(a.id) ?? 0);
}

// ---- Runs ------------------------------------------------------------------------------------------------------------

export type RunListItem = {
  id: string;
  automationId: string;
  automationName: string;
  status: string;
  message: string | null;
  createdAt: string;
  durationMs: number | null;
  retryCount: number;
  canRetry: boolean;
  canCancel: boolean;
};

const PAGE = 30;

export async function listRuns(
  userId: string,
  filter: { automationId?: string; status?: string; before?: string } = {},
): Promise<{ items: RunListItem[]; nextBefore: string | null }> {
  const rows = await db
    .select({ run: automationRuns, name: automations.name })
    .from(automationRuns)
    .innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .where(
      and(
        eq(automationRuns.userId, userId),
        filter.automationId ? eq(automationRuns.automationId, filter.automationId) : undefined,
        filter.status ? eq(automationRuns.status, filter.status) : undefined,
        filter.before ? lt(automationRuns.createdAt, new Date(filter.before)) : undefined,
      ),
    )
    .orderBy(desc(automationRuns.createdAt))
    .limit(PAGE + 1);
  const page = rows.slice(0, PAGE);
  return {
    items: page.map(({ run, name }) => ({
      id: run.id,
      automationId: run.automationId,
      automationName: name,
      status: run.status,
      message: lastMessage(run),
      createdAt: run.createdAt.toISOString(),
      durationMs:
        run.startedAt && run.endedAt ? run.endedAt.getTime() - run.startedAt.getTime() : null,
      retryCount: run.retryCount,
      canRetry: run.status === "FAILED",
      canCancel: run.status === "QUEUED" || run.status === "WAITING_APPROVAL",
    })),
    nextBefore: rows.length > PAGE ? page.at(-1)!.run.createdAt.toISOString() : null,
  };
}

export type RunStepDTO = {
  idx: number;
  kind: string;
  label: string;
  status: string;
  message: string | null;
};

export async function getRun(
  userId: string,
  runId: string,
): Promise<RunListItem & { steps: RunStepDTO[] }> {
  const [row] = await db
    .select({ run: automationRuns, name: automations.name })
    .from(automationRuns)
    .innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .where(and(eq(automationRuns.id, runId), eq(automationRuns.userId, userId)))
    .limit(1);
  if (!row) throw new AppError("NOT_FOUND");
  const steps = await db
    .select()
    .from(automationRunSteps)
    .where(eq(automationRunSteps.runId, runId))
    .orderBy(asc(automationRunSteps.idx));
  const def = row.run.definition;
  const labels = await loadLabels(userId, def as never);
  const n = def.conditions.length;
  const run = row.run;
  return {
    id: run.id,
    automationId: run.automationId,
    automationName: row.name,
    status: run.status,
    message: lastMessage(run),
    createdAt: run.createdAt.toISOString(),
    durationMs:
      run.startedAt && run.endedAt ? run.endedAt.getTime() - run.startedAt.getTime() : null,
    retryCount: run.retryCount,
    canRetry: run.status === "FAILED",
    canCancel: run.status === "QUEUED" || run.status === "WAITING_APPROVAL",
    steps: steps.map((s) => ({
      idx: s.idx,
      kind: s.kind,
      label:
        s.kind === "CONDITION"
          ? `If ${describeCondition(def.conditions[s.idx]!.type as ConditionType, def.conditions[s.idx]!.config, labels)}`
          : `Then ${describeAction(def.actions[s.idx - n]!.type as ActionType, def.actions[s.idx - n]!.config, labels)}`,
      status: s.status,
      message: s.errorCode ? errorMessage(s.errorCode) : null,
    })),
  };
}

// ---- Approvals -------------------------------------------------------------------------------------------------------

export type ApprovalItem = {
  id: string;
  summary: string;
  items: { type: string; id?: string; label: string }[];
  riskClass: string;
  status: string;
  createdAt: string;
  expiresAt: string;
  requesterType: string;
  requesterId: string;
  automationId: string | null;
};

export async function listApprovals(
  userId: string,
  status: string = "PENDING",
): Promise<ApprovalItem[]> {
  const rows = await db
    .select({ a: approvalRequests, automationId: automationRuns.automationId })
    .from(approvalRequests)
    .leftJoin(
      automationRuns,
      and(
        eq(automationRuns.id, approvalRequests.requesterId),
        eq(approvalRequests.requesterType, "AUTOMATION"),
      ),
    )
    .where(and(eq(approvalRequests.userId, userId), eq(approvalRequests.status, status)))
    .orderBy(desc(approvalRequests.createdAt))
    .limit(50);
  return rows.map(({ a, automationId }) => ({
    id: a.id,
    summary: a.summary,
    items: a.items,
    riskClass: a.riskClass,
    status: a.status,
    createdAt: a.createdAt.toISOString(),
    expiresAt: a.expiresAt.toISOString(),
    requesterType: a.requesterType,
    requesterId: a.requesterId,
    automationId,
  }));
}

export async function countPendingApprovals(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(approvalRequests)
    .where(and(eq(approvalRequests.userId, userId), eq(approvalRequests.status, "PENDING")));
  return row?.n ?? 0;
}

// ---- Choices for the builder -----------------------------------------------------------------------------------------

export type BuilderChoices = {
  projects: { id: string; name: string }[];
  tags: { id: string; name: string }[];
  templates: { id: string; name: string }[];
};

export async function builderChoices(userId: string): Promise<BuilderChoices> {
  const [p, t, tp] = await Promise.all([
    db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(and(eq(projects.userId, userId), isNull(projects.deletedAt)))
      .orderBy(asc(projects.name))
      .limit(200),
    db
      .select({ id: tags.id, name: tags.name })
      .from(tags)
      .where(eq(tags.userId, userId))
      .orderBy(asc(tags.name))
      .limit(200),
    db
      .select({ id: templates.id, name: templates.name })
      .from(templates)
      .where(and(eq(templates.userId, userId), isNull(templates.deletedAt)))
      .orderBy(asc(templates.name))
      .limit(100),
  ]);
  return { projects: p, tags: t, templates: tp };
}

/** Recent items to try an automation on (Test, and Run on a manual one). Titles go to the owner only. */
export async function recentSubjects(userId: string, type: "task" | "note") {
  if (type === "task") {
    return db
      .select({ id: tasks.id, title: tasks.title })
      .from(tasks)
      .where(and(eq(tasks.userId, userId), isNull(tasks.deletedAt)))
      .orderBy(desc(tasks.updatedAt))
      .limit(15);
  }
  return db
    .select({ id: notes.id, title: notes.title })
    .from(notes)
    .where(and(eq(notes.userId, userId), isNull(notes.deletedAt)))
    .orderBy(desc(notes.updatedAt))
    .limit(15);
}

export { ACTION_LABELS, CONDITION_LABELS };
