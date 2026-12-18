import { MessageCircle, MessageCircleQuestion, Bot, FileText } from "lucide-react";
import type { Command } from "./types";

// AI (V3 feature 11 §2). Every entry is absent when AI is off (§7). "Ask your workspace" is a mode switch handled by the
// menu, so it is a command only in the sense that typing "ask" finds it.

export const AI_COMMANDS: readonly Command[] = [
  {
    id: "ask-workspace",
    title: "Ask your workspace",
    keywords: ["question", "answer", "ai"],
    group: "ai",
    icon: MessageCircleQuestion,
    when: (ctx) => ctx.aiEnabled,
    run: { type: "action", id: "ask" },
  },
  {
    id: "do-this-for-me",
    title: "Do this for me…",
    keywords: ["agent", "goal", "run the assistant", "task for the assistant"],
    stepTitle: "What should the assistant do?",
    group: "ai",
    icon: Bot,
    quick: true,
    when: (ctx) => ctx.aiEnabled && ctx.agentEnabled,
    run: { type: "input", input: "agent-goal" },
  },
  {
    id: "open-assistant",
    title: "Open the assistant",
    keywords: ["chat", "conversation"],
    group: "ai",
    icon: MessageCircle,
    when: (ctx) => ctx.aiEnabled,
    run: { type: "href", href: "/assistant" },
  },
  {
    id: "summarize-note",
    title: "Summarize this note",
    keywords: ["summary", "summarise", "tl;dr"],
    group: "ai",
    icon: FileText,
    when: (ctx) => ctx.aiEnabled && ctx.page.has("summarize"),
    run: { type: "page", id: "summarize" },
  },
];
