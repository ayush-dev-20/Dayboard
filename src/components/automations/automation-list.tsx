"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Copy, Ellipsis, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  deleteAutomation,
  duplicateAutomation,
  restoreAutomation,
  setAutomationEnabled,
} from "@/actions/automations";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import type { AutomationListItem } from "@/modules/automations/queries";
import { StatusLabel } from "./status";

/**
 * The automations as a hairline list (V3 feature 08 §7): name, the preview sentence, an On/Off switch with its words, and the
 * last run with its result. Turning on from here needs the preview to have been read in the builder first.
 */
export function AutomationList({ items }: { items: AutomationListItem[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);

  async function toggle(item: AutomationListItem, on: boolean) {
    if (on && !item.previewed) {
      toast("Open it and read what it will do first.", {
        action: { label: "Open", onClick: () => router.push(`/automations/${item.id}`) },
      });
      return;
    }
    setBusy(item.id);
    const result = await setAutomationEnabled({ id: item.id, enabled: on });
    setBusy(null);
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    router.refresh();
  }

  async function duplicate(item: AutomationListItem) {
    const result = await duplicateAutomation({ id: item.id });
    if (!result.ok) return void toast.error(result.error.message);
    toast("Duplicated. The copy is turned off.", {
      action: { label: "Open", onClick: () => router.push(`/automations/${result.data.id}`) },
    });
    router.refresh();
  }

  async function remove(item: AutomationListItem) {
    const result = await deleteAutomation({ id: item.id });
    if (!result.ok) return void toast.error(result.error.message);
    toast("Automation deleted.", {
      action: {
        label: "Undo",
        onClick: async () => {
          const back = await restoreAutomation({ id: item.id });
          if (back.ok) router.refresh();
          else toast.error(back.error.message);
        },
      },
    });
    router.refresh();
  }

  return (
    <ul aria-label="Automations">
      {items.map((item) => (
        <li key={item.id} className="flex items-start gap-3 border-b border-border py-4">
          <div className="min-w-0 flex-1">
            <Link href={`/automations/${item.id}`} className="type-label-lg hover:underline">
              {item.name}
            </Link>
            <p className="mt-0.5 type-body-md text-muted-foreground">{item.sentence}</p>
            {item.disabledMessage && item.disabledReason !== "USER" ? (
              <p className="mt-1 type-body-sm text-foreground">{item.disabledMessage}</p>
            ) : null}
            <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 type-body-sm text-muted-foreground">
              {item.lastRun ? (
                <>
                  <StatusLabel status={item.lastRun.status} />
                  {item.lastRun.message ? <span>{item.lastRun.message}</span> : null}
                </>
              ) : (
                <span>Not run yet</span>
              )}
              {item.pendingApprovals > 0 ? (
                <Link href="/automations?tab=approvals" className="text-primary hover:underline">
                  {item.pendingApprovals} waiting for approval
                </Link>
              ) : null}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="type-label-md text-muted-foreground" aria-hidden>
              {item.enabled ? "On" : "Off"}
            </span>
            <Switch
              checked={item.enabled}
              disabled={busy === item.id || !item.valid}
              onCheckedChange={(on) => toggle(item, on)}
              aria-label={`${item.name}: ${item.enabled ? "on" : "off"}`}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`More for ${item.name}`}
                  className="inline-flex size-11 items-center justify-center rounded-md hover:bg-accent md:size-8"
                >
                  <Ellipsis className="size-4" strokeWidth={1.5} aria-hidden />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => duplicate(item)}>
                  <Copy strokeWidth={1.5} aria-hidden /> Duplicate
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => remove(item)}>
                  <Trash2 strokeWidth={1.5} aria-hidden /> Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </li>
      ))}
    </ul>
  );
}
