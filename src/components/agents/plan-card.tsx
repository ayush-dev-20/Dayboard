"use client";

import { Check, CircleAlert, Hourglass } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { editAgentPlan, applyAgentPlan } from "@/actions/agents";
import { decideApproval } from "@/actions/automations";
import { Button } from "@/components/ui/button";
import { PLAN_STATUS_TEXT } from "@/modules/agents/labels";
import type { PlanView } from "@/modules/agents/queries";

type Edit = { include: boolean; title?: string; dueDate?: string | null };

/**
 * The approval card (V3 feature 09 §6, UI/UX spec §10): "The assistant wants to:", the list, **Review** (the exact rows, with a
 * tick, an editable title and an editable date), **Approve** and **Reject**. A plan of ten or more changes has a stronger heading
 * and its Approve button waits until Review has been opened. Approving sends the edited rows first (so the approval covers exactly
 * what is on screen), then the decision, then applies.
 */
export function PlanCard({ plan, onChanged }: { plan: PlanView; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const headingId = useId();
  const bulk = plan.risk === "LOCAL_DESTRUCTIVE";
  const waiting = plan.status === "PENDING" && plan.approvalStatus === "PENDING";

  const edit = (id: string): Edit => edits[id] ?? { include: true };
  const set = (id: string, patch: Partial<Edit>) =>
    setEdits((all) => ({ ...all, [id]: { ...edit(id), ...patch } }));
  const included = plan.rows.filter((r) => edit(r.id).include).length;
  const changed = plan.rows.some((r) => {
    const e = edits[r.id];
    return e && (!e.include || e.title !== undefined || e.dueDate !== undefined);
  });

  async function approve() {
    if (!plan.approvalId) return;
    setBusy(true);
    try {
      if (changed) {
        const saved = await editAgentPlan({
          planId: plan.id,
          rows: plan.rows.map((r) => ({
            id: r.id,
            include: edit(r.id).include,
            ...(edit(r.id).title !== undefined ? { title: edit(r.id).title } : {}),
            ...(edit(r.id).dueDate !== undefined ? { dueDate: edit(r.id).dueDate } : {}),
          })),
        });
        if (!saved.ok) return void toast.error(saved.error.message);
        if (saved.data.rejected) {
          toast("Nothing was left to apply, so it was rejected.");
          return;
        }
      }
      const decided = await decideApproval({ id: plan.approvalId, decision: "APPROVED" });
      if (!decided.ok) return void toast.error(decided.error.message);
      const applied = await applyAgentPlan({ approvalId: plan.approvalId });
      if (!applied.ok) {
        toast.error(applied.error.message);
        return;
      }
      toast(
        applied.data.failed
          ? `Applied ${applied.data.applied}, ${applied.data.failed} couldn’t be applied.`
          : `Done. ${applied.data.applied} ${applied.data.applied === 1 ? "change" : "changes"} made.`,
      );
    } finally {
      setBusy(false);
      onChanged();
    }
  }

  async function reject() {
    if (!plan.approvalId) return;
    setBusy(true);
    const result = await decideApproval({ id: plan.approvalId, decision: "REJECTED" });
    setBusy(false);
    if (!result.ok) toast.error(result.error.message);
    else toast("Rejected. Nothing was changed.");
    onChanged();
  }

  if (!waiting) {
    const applied = plan.status === "APPLIED";
    return (
      <section
        aria-label="Proposal"
        data-testid="plan-card"
        className="rounded-lg border border-border p-4"
      >
        <p className="type-label-lg flex items-center gap-1.5">
          {applied ? (
            <Check className="size-4" strokeWidth={1.5} aria-hidden />
          ) : plan.status === "APPLYING" ? (
            <Hourglass className="size-4" strokeWidth={1.5} aria-hidden />
          ) : plan.status === "FAILED" ? (
            <CircleAlert className="size-4 text-destructive" strokeWidth={1.5} aria-hidden />
          ) : null}
          <span data-testid="plan-status">{PLAN_STATUS_TEXT[plan.status] ?? plan.status}</span>
          <span className="font-normal text-muted-foreground">· {plan.summary}</span>
        </p>
        {plan.autoApproved ? (
          <p className="mt-1 type-body-sm text-muted-foreground">
            Applied without asking, because you allowed small reversible changes.
          </p>
        ) : null}
        {applied || plan.status === "APPLYING" ? (
          <ul className="mt-3 flex flex-col gap-1">
            {plan.rows.map((r) => (
              <li key={r.id} className="type-body-md">
                {r.label}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 type-body-sm text-muted-foreground">Nothing was changed.</p>
        )}
      </section>
    );
  }

  return (
    <section
      aria-labelledby={headingId}
      data-testid="plan-card"
      className={
        bulk ? "rounded-lg border-2 border-foreground p-4" : "rounded-lg border border-border p-4"
      }
    >
      <h3 id={headingId} className="type-label-lg">
        {bulk
          ? `This changes ${plan.rows.length} items at once. Read it through before you approve.`
          : "The assistant wants to:"}
      </h3>
      <p className="mt-1 type-body-md" data-testid="plan-summary">
        {plan.summary}
      </p>
      <p className="mt-0.5 type-body-sm text-muted-foreground">
        Nothing has been changed yet. It expires after 7 days.
      </p>

      {open ? (
        <ul aria-label="What would change" className="mt-3 flex flex-col divide-y divide-border">
          {plan.rows.map((r) => {
            const e = edit(r.id);
            const inputId = `${headingId}-${r.id}`;
            return (
              <li key={r.id} className="flex flex-col gap-1.5 py-2.5" data-testid="plan-row">
                <div className="flex items-start gap-2.5">
                  <input
                    type="checkbox"
                    id={`${inputId}-use`}
                    checked={e.include}
                    onChange={(event) => set(r.id, { include: event.target.checked })}
                    className="mt-1 size-4 shrink-0 accent-primary"
                  />
                  <label htmlFor={`${inputId}-use`} className="min-w-0 type-body-md">
                    <span className={e.include ? "" : "text-muted-foreground line-through"}>
                      {r.label}
                    </span>
                    {r.detail ? (
                      <span className="block type-body-sm text-muted-foreground">{r.detail}</span>
                    ) : null}
                  </label>
                </div>
                {e.include && (r.editable.title !== null || r.editable.dueDate !== undefined) ? (
                  <div className="ml-6.5 flex flex-wrap gap-2">
                    {r.editable.title !== null ? (
                      <div className="flex min-w-48 flex-1 flex-col gap-1">
                        <label
                          htmlFor={`${inputId}-title`}
                          className="type-label-md text-muted-foreground"
                        >
                          Title
                        </label>
                        <input
                          id={`${inputId}-title`}
                          value={e.title ?? r.editable.title}
                          maxLength={200}
                          onChange={(event) => set(r.id, { title: event.target.value })}
                          className="block h-11 w-full rounded-md border border-input bg-background px-3 md:h-9 md:text-[14px]"
                        />
                      </div>
                    ) : null}
                    {r.editable.dueDate !== undefined ? (
                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor={`${inputId}-date`}
                          className="type-label-md text-muted-foreground"
                        >
                          Due date
                        </label>
                        <input
                          id={`${inputId}-date`}
                          type="date"
                          value={
                            e.dueDate !== undefined ? (e.dueDate ?? "") : (r.editable.dueDate ?? "")
                          }
                          onChange={(event) => set(r.id, { dueDate: event.target.value || null })}
                          className="block h-11 rounded-md border border-input bg-background px-3 md:h-9 md:text-[14px]"
                        />
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Hide details" : "Review"}
        </Button>
        <Button
          onClick={() => void approve()}
          disabled={busy || included === 0 || (bulk && !open)}
          aria-describedby={bulk && !open ? `${headingId}-why` : undefined}
        >
          Approve{changed && included > 0 ? ` ${included}` : ""}
        </Button>
        <Button variant="secondary" onClick={() => void reject()} disabled={busy}>
          Reject
        </Button>
      </div>
      {bulk && !open ? (
        <p id={`${headingId}-why`} className="mt-2 type-body-sm text-muted-foreground">
          Open Review first. Approve is available once you have looked at every change.
        </p>
      ) : null}
    </section>
  );
}
