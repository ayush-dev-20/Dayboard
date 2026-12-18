"use client";

import { Command } from "lucide-react";
import { useCommandMenu } from "./command-context";

/** "Search and commands" at the top of More on a phone: the same command menu, one tap away (V3 feature 11 §4). */
export function OpenCommandsRow({ className }: { className?: string }) {
  const command = useCommandMenu();
  return (
    <button type="button" onClick={() => command.open("search")} className={className}>
      <Command className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden />
      Search and commands
    </button>
  );
}
