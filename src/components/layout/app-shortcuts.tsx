"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useCommandMenu } from "@/components/command/command-context";
import { requestVoice } from "@/components/voice/voice-context";
import { useVoiceAvailable } from "@/components/voice/use-voice-available";
import { FOCUS_ADD_EVENT, isShortcut, isTypingTarget } from "@/lib/shortcuts";
import { useSidebar } from "./sidebar-state";

/**
 * Single-key shortcuts: N starts a new task, T a new todo, Shift+N a new note, C a quick capture,
 * V a voice capture (when it is on), and ⌘\ toggles the sidebar rail. They do nothing while
 * the person is typing, while a dialog or menu is open, or when Ctrl, Cmd or Alt is held.
 */
export function AppShortcuts() {
  const router = useRouter();
  const command = useCommandMenu();
  const sidebar = useSidebar();
  const voiceAvailable = useVoiceAvailable();

  useEffect(() => {
    function startNew(view: "tasks" | "todos") {
      const here = new URL(window.location.href);
      const onTasks = here.pathname === "/tasks";
      const currentView = here.searchParams.get("view") === "todos" ? "todos" : "tasks";

      if (onTasks && currentView === view) {
        window.dispatchEvent(new Event(FOCUS_ADD_EVENT));
        return;
      }
      router.push(view === "todos" ? "/tasks?view=todos&focus=add" : "/tasks?focus=add");
    }

    function onKeyDown(event: KeyboardEvent) {
      // ⌘\ (Ctrl+\ elsewhere) collapses or expands the desktop sidebar. Not while typing.
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key === "\\" &&
        !event.defaultPrevented &&
        !isTypingTarget(event.target)
      ) {
        event.preventDefault();
        sidebar.toggle();
        return;
      }
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      // The assistant's floating panel is not modal: single keys keep working beside it.
      if (
        document.querySelector(
          '[role="dialog"]:not([data-nonmodal]), [role="menu"], [role="listbox"]',
        )
      )
        return;

      if (isShortcut(event, "new-note")) {
        event.preventDefault();
        router.push("/notes/new");
      } else if (isShortcut(event, "new-task")) {
        event.preventDefault();
        startNew("tasks");
      } else if (isShortcut(event, "new-todo")) {
        event.preventDefault();
        startNew("todos");
      } else if (isShortcut(event, "capture-to-inbox")) {
        // Quick capture to the Inbox, from anywhere.
        event.preventDefault();
        command.open("capture");
      } else if (voiceAvailable && isShortcut(event, "record-voice-capture")) {
        // A voice capture, from anywhere (V2 feature 13 §3).
        event.preventDefault();
        requestVoice();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [router, command, sidebar, voiceAvailable]);

  return null;
}
