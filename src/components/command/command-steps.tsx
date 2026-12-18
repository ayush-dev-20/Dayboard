"use client";

import { useEffect, useMemo, useState } from "react";
import { Command } from "cmdk";
import { ArrowLeft } from "lucide-react";
import { listAutomationPicks } from "@/actions/automations";
import { Kbd } from "@/components/ui/kbd";
import type { AutomationPick } from "@/modules/automations/queries";
import type { Command as CommandDef, PickerId } from "@/lib/commands/types";

// The second step of a command (V3 feature 11 §3): a searchable picker or a one-line input, in the same dialog. Back and
// Esc go one step back; Backspace in an empty field does too. Everything here is plain text with real labels.

const ROW =
  "flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-2 type-body-md data-[selected=true]:bg-primary-subtle md:min-h-9";

function StepHeader({ onBack, children }: { onBack: () => void; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 border-b border-border px-2 md:px-3">
      <button
        type="button"
        onClick={onBack}
        aria-label="Back"
        className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground md:size-9"
      >
        <ArrowLeft className="size-4" strokeWidth={1.5} aria-hidden />
      </button>
      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
      <Kbd>esc</Kbd>
    </div>
  );
}

const EMPTY_TEXT: Record<"automation-run" | "automation-enable" | "automation-disable", string> = {
  "automation-run":
    "No automation here can be run by hand. Only a manual automation that is on appears.",
  "automation-enable": "Every automation is already on.",
  "automation-disable": "No automation is on.",
};

/** Choose one of the person's automations (at most 20, from the server, scoped to them). */
export function AutomationPickStep({
  command,
  picker,
  onBack,
  onChoose,
}: {
  command: CommandDef;
  picker: PickerId;
  onBack: () => void;
  onChoose: (pick: AutomationPick) => void;
}) {
  const kind = picker.replace("automation-", "") as "run" | "enable" | "disable";
  const [items, setItems] = useState<AutomationPick[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState("");

  useEffect(() => {
    let cancelled = false;
    void listAutomationPicks({ for: kind }).then((result) => {
      if (cancelled) return;
      if (result.ok) setItems(result.data);
      else setFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [kind]);

  const shown = useMemo(() => {
    const q = text.trim().toLowerCase();
    return (items ?? []).filter((i) => !q || i.name.toLowerCase().includes(q));
  }, [items, text]);
  const title = command.stepTitle ?? command.title;

  return (
    <Command
      shouldFilter={false}
      loop
      label={title}
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(e) => {
        if (e.key === "Backspace" && text === "") {
          e.preventDefault();
          onBack();
        }
      }}
    >
      <StepHeader onBack={onBack}>
        <Command.Input
          autoFocus
          value={text}
          onValueChange={setText}
          placeholder={title}
          aria-label={title}
          className="h-12 min-w-0 bg-transparent text-[16px] outline-none placeholder:text-muted-foreground md:text-[14px]"
        />
      </StepHeader>
      <Command.List className="max-h-[min(380px,calc(100dvh-14rem))] min-h-0 overflow-y-auto p-2 max-md:max-h-none max-md:flex-1">
        {shown.map((item) => (
          <Command.Item
            key={item.id}
            value={`pick:${item.id}`}
            onSelect={() => onChoose(item)}
            className={ROW}
          >
            <span className="min-w-0 flex-1 truncate">
              {item.name}
              <span className="ml-2 type-body-sm text-muted-foreground">{item.sentence}</span>
            </span>
          </Command.Item>
        ))}
        {items === null && !failed ? (
          <p className="px-2 py-2 type-body-sm text-muted-foreground" role="status">
            Loading…
          </p>
        ) : null}
        {failed ? (
          <p role="alert" className="px-2 py-2 type-body-sm text-destructive">
            Couldn’t load your automations. Go back and try again.
          </p>
        ) : null}
        {items && items.length === 0 ? (
          <p className="px-2 py-2 type-body-sm text-muted-foreground" role="status">
            {EMPTY_TEXT[picker as keyof typeof EMPTY_TEXT]}
          </p>
        ) : null}
        {items && items.length > 0 && shown.length === 0 ? (
          <p className="px-2 py-2 type-body-sm text-muted-foreground" role="status">
            Nothing matches “{text.trim()}”.
          </p>
        ) : null}
      </Command.List>
    </Command>
  );
}

/** A one-line free-text step ("Do this for me…", "Draw a diagram with AI…"). Enter hands the words to the feature. */
export function InputStep({
  command,
  initial,
  onBack,
  onSubmit,
}: {
  command: CommandDef;
  initial: string;
  onBack: () => void;
  onSubmit: (text: string) => void;
}) {
  const [text, setText] = useState(initial);
  const title = command.stepTitle ?? command.title;
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        const trimmed = text.trim();
        if (trimmed) onSubmit(trimmed);
      }}
    >
      <StepHeader onBack={onBack}>
        <input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Backspace" && text === "") {
              e.preventDefault();
              onBack();
            }
          }}
          maxLength={1000}
          placeholder={title}
          aria-label={title}
          autoComplete="off"
          className="h-12 min-w-0 bg-transparent text-[16px] outline-none placeholder:text-muted-foreground md:text-[14px]"
        />
      </StepHeader>
      <p className="px-4 py-3 type-body-sm text-muted-foreground">
        {command.run.type === "input" && command.run.input === "agent-goal"
          ? "Press Enter to open it on the Assistant page. Nothing runs until you start it there."
          : "Press Enter to start. Nothing is saved until you confirm the preview."}
      </p>
    </form>
  );
}
