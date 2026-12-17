"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { decideApproval } from "@/actions/automations";
import { PlanCard } from "@/components/agents/plan-card";
import { Button } from "@/components/ui/button";
import { formatCompact } from "@/lib/dates/relative";
import type { PlanView } from "@/modules/agents/queries";
import type { ApprovalItem } from "@/modules/automations/queries";

/**
 * Pending approvals (V3 feature 08 §7, UI/UX spec §10): what it wants to do, **Review** (the exact thing), **Approve** and
 * **Reject**. One card per request, because each is a discrete decision. Focus moves to the next card after an answer.
 */
export function ApprovalsList({
  items,
  plans = {},
  nowMs,
  timeZone,
}: {
  items: ApprovalItem[];
  /** The plan behind each approval an agent asked for, keyed by approval id. */
  plans?: Record<
    string,
    { runId: string; goal: string; origin: string; clientLabel: string | null; plan: PlanView }
  >;
  nowMs: number;
  timeZone: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function decide(item: ApprovalItem, decision: "APPROVED" | "REJECTED") {
    setBusy(item.id);
    const result = await decideApproval({ id: item.id, decision });
    setBusy(null);
    if (!result.ok) {
      toast.error(result.error.message);
      router.refresh();
      return;
    }
    toast(
      decision === "APPROVED"
        ? "Approved. It will run shortly."
        : "Rejected. The rest of the run is cancelled.",
    );
    router.refresh();
  }

  if (items.length === 0) {
    return <p className="type-body-md text-muted-foreground">Nothing is waiting for you.</p>;
  }
  return (
    <ul aria-label="Approvals" className="flex flex-col gap-3">
      {items.map((item) => {
        const agent = plans[item.id];
        if (agent) {
          return (
            <li key={item.id} data-testid="approval-card" className="flex flex-col gap-1.5">
              <p className="type-body-sm text-muted-foreground">
                {agent.clientLabel ?? "From “Do this for me”"} ·{" "}
                <Link
                  href={`/assistant?mode=run&run=${agent.runId}`}
                  className="text-primary underline"
                >
                  Open the run
                </Link>
              </p>
              <PlanCard plan={agent.plan} onChanged={() => router.refresh()} />
            </li>
          );
        }
        return (
          <li
            key={item.id}
            className="rounded-lg border border-border p-4"
            data-testid="approval-card"
          >
            <p className="type-label-lg">{item.summary}</p>
            <p className="mt-0.5 type-body-sm text-muted-foreground">
              Asked {formatCompact(new Date(item.createdAt), new Date(nowMs), timeZone)} ago. It
              expires after 7 days.
            </p>
            {open === item.id ? (
              <ul
                className="mt-3 flex flex-col gap-1 border-l-2 border-border pl-4"
                aria-label="What would change"
              >
                {item.items.map((i, n) => (
                  <li key={n} className="type-body-md">
                    {i.label}
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                variant="ghost"
                onClick={() => setOpen(open === item.id ? null : item.id)}
                aria-expanded={open === item.id}
              >
                {open === item.id ? "Hide details" : "Review"}
              </Button>
              <Button onClick={() => decide(item, "APPROVED")} disabled={busy === item.id}>
                Approve
              </Button>
              <Button
                variant="secondary"
                onClick={() => decide(item, "REJECTED")}
                disabled={busy === item.id}
              >
                Reject
              </Button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
