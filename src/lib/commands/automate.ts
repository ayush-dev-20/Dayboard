import { Play, Power, PowerOff, ShieldCheck, Workflow } from "lucide-react";
import type { Command } from "./types";

// Automate (V3 feature 11 §2). Each one calls the same action as the Automations page (`runAutomationNow`,
// `setAutomationEnabled`); the server checks it again.

export const AUTOMATE_COMMANDS: readonly Command[] = [
  {
    id: "run-automation",
    title: "Run automation…",
    keywords: ["automation", "workflow", "start"],
    stepTitle: "Choose an automation to run",
    group: "automate",
    icon: Play,
    run: { type: "pick", picker: "automation-run" },
  },
  {
    id: "turn-automation-on",
    title: "Turn automation on…",
    keywords: ["enable", "automation"],
    stepTitle: "Choose an automation to turn on",
    group: "automate",
    icon: Power,
    run: { type: "pick", picker: "automation-enable" },
  },
  {
    id: "turn-automation-off",
    title: "Turn automation off…",
    keywords: ["disable", "pause", "automation"],
    stepTitle: "Choose an automation to turn off",
    group: "automate",
    icon: PowerOff,
    run: { type: "pick", picker: "automation-disable" },
  },
  {
    id: "automation-activity",
    title: "Open automation activity",
    keywords: ["runs", "history", "log"],
    group: "automate",
    icon: Workflow,
    run: { type: "href", href: "/automations?tab=activity" },
  },
  {
    id: "review-approvals",
    title: "Review approvals",
    keywords: ["approve", "waiting", "pending"],
    group: "automate",
    icon: ShieldCheck,
    hint: (ctx) => (ctx.pendingApprovals > 0 ? `${ctx.pendingApprovals} waiting` : null),
    run: { type: "href", href: "/automations?tab=approvals" },
  },
];
