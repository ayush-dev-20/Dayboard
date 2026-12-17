"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/settings/account", label: "Account" },
  { href: "/settings/appearance", label: "Appearance", short: "Look" },
  { href: "/settings/productivity", label: "Productivity" },
  { href: "/settings/ai", label: "AI" },
  { href: "/settings/memory", label: "Memory" },
  { href: "/settings/tags", label: "Tags" },
  { href: "/settings/notifications", label: "Notifications", short: "Alerts" },
  { href: "/settings/calendar", label: "Calendar" },
  { href: "/settings/connections", label: "Connections", short: "Tools" },
  { href: "/settings/app", label: "App" },
] as const;

export function SettingsTabs({
  showCalendar = false,
  showConnections = false,
}: {
  showCalendar?: boolean;
  showConnections?: boolean;
}) {
  const pathname = usePathname();
  const tabs = TABS.filter(
    (tab) =>
      (showCalendar || tab.href !== "/settings/calendar") &&
      (showConnections || tab.href !== "/settings/connections"),
  );

  return (
    <nav aria-label="Settings sections" className="border-b border-border">
      <ul className="-mb-px flex gap-5 overflow-x-auto">
        {tabs.map((tab) => {
          const active = pathname === tab.href;
          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex h-11 items-center border-b-2 type-body-md whitespace-nowrap md:h-9",
                  active
                    ? "border-primary font-semibold text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {"short" in tab ? (
                  <>
                    <span className="md:hidden">{tab.short}</span>
                    <span className="hidden md:inline">{tab.label}</span>
                  </>
                ) : (
                  tab.label
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
