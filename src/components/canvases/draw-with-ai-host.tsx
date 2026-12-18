"use client";

import { useEffect, useState } from "react";
import { useWorkspace } from "@/components/workspace/workspace-context";
import { DrawWithAiDialog } from "./draw-with-ai-dialog";

// "Draw a diagram with AI…" from the command menu (V3 feature 11): one dialog mounted in the app shell and opened by an
// event, like the template picker, so the menu closes first and dialogs are never nested. Create canvas makes a new
// canvas; from inside a canvas the page's own "Draw with AI" adds to that canvas instead.

const OPEN_EVENT = "dayboard:draw-with-ai";

/** Opens the dialog from anywhere, with words to start from. */
export function openDrawWithAi(prompt = "") {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { prompt } }));
}

export function DrawWithAiHost() {
  const { aiEnabled } = useWorkspace();
  // `n` changes on every request, so each one gets a fresh dialog that starts from its own words.
  const [request, setRequest] = useState<{ n: number; prompt: string } | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const prompt = (event as CustomEvent<{ prompt?: string }>).detail?.prompt ?? "";
      setRequest((r) => ({ n: (r?.n ?? 0) + 1, prompt: prompt.slice(0, 2000) }));
      setOpen(true);
    };
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, []);

  if (!aiEnabled || !request) return null;
  return (
    <DrawWithAiDialog
      key={request.n}
      open={open}
      onOpenChange={setOpen}
      initialPrompt={request.prompt}
    />
  );
}
