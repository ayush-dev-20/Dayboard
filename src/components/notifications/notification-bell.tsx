"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Bell } from "lucide-react";
import { listNotifications, markNotificationsRead } from "@/actions/comments";
import { timeAgo } from "@/components/comments/comments-section";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { NotificationDTO } from "@/modules/comments/notifications";

const POLL_MS = 60_000;

/** One line for a notification, from its kind and the (access-checked) title. Never comment text. */
export function describeNotification(n: NotificationDTO): string {
  const who = n.actorName ?? "Someone";
  if (n.resourceType === "AUTOMATION") {
    const name = n.title ? `“${n.title}”` : "An automation";
    if (!n.available) return "An automation: no longer available";
    if (n.kind === "AUTOMATION_APPROVAL") return `${name} is waiting for your approval`;
    if (n.kind === "AUTOMATION_DISABLED") return `${name} was turned off`;
    return `${name} has something for you`;
  }
  if (n.resourceType === "AGENT_RUN") {
    if (!n.available) return "A run: no longer available";
    return n.kind === "AGENT_FAILED"
      ? "A run didn’t finish"
      : "The assistant has changes waiting for your approval";
  }
  const kind =
    n.resourceType === "PROJECT" ? "project" : n.resourceType === "NOTE" ? "note" : "task";
  if (!n.available && n.kind !== "SHARE_INVITE") return `${who}: no longer available`;
  const title = n.title ? `“${n.title}”` : `a ${kind}`;
  switch (n.kind) {
    case "COMMENT_MENTION":
      return `${who} mentioned you in ${title}`;
    case "COMMENT_REPLY":
      return `${who} replied in ${title}`;
    case "COMMENT_ON_YOUR_ITEM":
      return `${who} commented on ${title}`;
    case "SHARE_INVITE":
      return `${who} invited you to a ${kind}`;
    case "SHARE_ROLE_CHANGED":
      return `${who} changed your access to ${title}`;
    case "SHARE_REMOVED":
      return `${who} removed your access to ${title}`;
    default:
      return `${who}: ${title}`;
  }
}

/**
 * The bell in the top bar (V3 feature 06 §6): an unread count as text (capped "9+"), refreshed every minute while the tab is
 * visible and on focus; a popover with the list grouped Today and Earlier, unread marked with a dot and bold text, and Mark
 * all read. A target the person can no longer see reads "No longer available" and is not a link.
 */
export function NotificationBell() {
  const router = useRouter();
  const [count, setCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationDTO[] | null>(null);

  // `force` is the first read when the bell appears: it does not wait for the tab to be in front.
  const refreshCount = useCallback(async (force = false): Promise<boolean> => {
    if (!force && document.visibilityState !== "visible") return true;
    try {
      const response = await fetch("/api/notifications/unread-count", { cache: "no-store" });
      if (!response.ok) return false;
      setCount(((await response.json()) as { count: number }).count);
      return true;
    } catch {
      // Offline: the number stays as it was.
      return false;
    }
  }, []);

  useEffect(() => {
    let retry: number | undefined;
    // A first read that fails is tried once more soon, so a brief hiccup does not leave the bell blank for a minute.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the count when the bell mounts
    void refreshCount(true).then((ok) => {
      if (!ok) retry = window.setTimeout(() => void refreshCount(true), 4000);
    });
    const timer = setInterval(() => void refreshCount(), POLL_MS);
    const again = () => void refreshCount();
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      clearTimeout(retry);
      clearInterval(timer);
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [refreshCount]);

  async function load() {
    const result = await listNotifications();
    if (result.ok) setItems(result.data);
  }

  async function choose(n: NotificationDTO) {
    if (!n.available || !n.href) return;
    setOpen(false);
    if (!n.read) {
      setCount((c) => Math.max(0, c - 1));
      void markNotificationsRead({ ids: [n.id] });
    }
    router.push(n.href);
  }

  async function markAll() {
    await markNotificationsRead({ all: true });
    setCount(0);
    setItems((list) => list?.map((n) => ({ ...n, read: true })) ?? null);
  }

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const today = (items ?? []).filter((n) => new Date(n.createdAt) >= startOfToday);
  const earlier = (items ?? []).filter((n) => new Date(n.createdAt) < startOfToday);
  const shown = count > 9 ? "9+" : String(count);

  const group = (label: string, list: NotificationDTO[]) =>
    list.length === 0 ? null : (
      <section aria-label={label} key={label}>
        <h3 className="px-3 pt-3 pb-1 type-label-caps text-muted-foreground">{label}</h3>
        <ul>
          {list.map((n) => (
            <li key={n.id}>
              <button
                type="button"
                disabled={!n.available}
                onClick={() => void choose(n)}
                className={cn(
                  "flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-accent disabled:cursor-default disabled:hover:bg-transparent",
                  !n.available && "text-muted-foreground",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "mt-2 size-2 shrink-0 rounded-full",
                    n.read ? "bg-transparent" : "bg-primary",
                  )}
                />
                <span className="min-w-0 flex-1">
                  <span className={cn("block type-body-md", !n.read && "font-semibold")}>
                    {describeNotification(n)}
                    {!n.read ? <span className="sr-only"> (unread)</span> : null}
                  </span>
                  <span className="block type-body-sm text-muted-foreground">
                    {timeAgo(n.createdAt)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) void load();
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Notifications, ${count} unread`}
          className="relative inline-flex size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground md:size-8"
        >
          <Bell className="size-4" strokeWidth={1.5} aria-hidden />
          {count > 0 ? (
            <span
              aria-hidden
              className="absolute top-0.5 right-0 inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 type-data-sm text-primary-foreground"
            >
              {shown}
            </span>
          ) : null}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[22rem] p-0">
        <div className="flex items-center justify-between border-b border-border px-3 py-2">
          <h2 className="type-label-md">Notifications</h2>
          <Button variant="ghost" onClick={() => void markAll()} disabled={count === 0}>
            Mark all read
          </Button>
        </div>
        <div className="max-h-[60vh] overflow-y-auto pb-2">
          {items === null ? (
            <p className="p-3 type-body-sm text-muted-foreground">Loading…</p>
          ) : items.length === 0 ? (
            <p className="p-3 type-body-md text-muted-foreground">You&apos;re up to date.</p>
          ) : (
            <>
              {group("Today", today)}
              {group("Earlier", earlier)}
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
