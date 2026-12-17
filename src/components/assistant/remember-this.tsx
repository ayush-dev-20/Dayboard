"use client";

import { Bookmark } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { rememberFromChatAction } from "@/actions/memory";
import { useWorkspace } from "@/components/workspace/workspace-context";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  CATEGORY_LABELS,
  MEMORY_CATEGORIES,
  MEMORY_MAX_CHARS,
  type MemoryCategory,
} from "@/lib/memory/types";

// "Remember this" on a chat message (V3 feature 10 §4). It opens a small card with the text, which the person can edit, and a
// category; nothing is kept until they press Save. Offered only while memory is on.

/** The first sentence-ish of an answer, without [S1] labels, as a starting point the person edits. */
export function startingText(text: string): string {
  const plain = text
    .replace(/\s?\[S\d{1,2}(?:\s*,\s*S\d{1,2})*\]/g, "")
    .replace(/^>\s?/gm, "")
    .trim();
  return plain.slice(0, MEMORY_MAX_CHARS).trim();
}

export function RememberThis({ text }: { text: string }) {
  const { memoryEnabled } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [category, setCategory] = useState<MemoryCategory>("OTHER");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textId = useId();
  const categoryId = useId();

  if (!memoryEnabled) return null;

  async function save() {
    setBusy(true);
    setError(null);
    const result = await rememberFromChatAction({ category, text: value });
    setBusy(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setOpen(false);
    toast.success(result.data.merged ? "You already keep that." : "Remembered.");
  }

  return (
    <>
      <Button
        variant="ghost"
        onClick={() => {
          setValue(startingText(text));
          setError(null);
          setOpen(true);
        }}
      >
        <Bookmark className="size-4" strokeWidth={1.5} aria-hidden />
        Remember this
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Remember this</DialogTitle>
          <DialogDescription>
            Dayboard keeps only what you save here. You can change or forget it in Settings →
            Memory.
          </DialogDescription>
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor={textId}>What to remember</Label>
              <textarea
                id={textId}
                value={value}
                maxLength={MEMORY_MAX_CHARS}
                onChange={(e) => setValue(e.target.value)}
                className="block min-h-20 w-full resize-y rounded-md border border-input bg-background px-3 py-2 type-body-md text-foreground"
              />
              <p className="type-body-sm text-muted-foreground">
                {value.length} of {MEMORY_MAX_CHARS} characters
              </p>
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor={categoryId}>Category</Label>
              <NativeSelect
                id={categoryId}
                value={category}
                onChange={(e) => setCategory(e.target.value as MemoryCategory)}
              >
                {MEMORY_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABELS[c]}
                  </option>
                ))}
              </NativeSelect>
            </div>
            {error ? (
              <p role="alert" className="type-body-sm text-destructive">
                {error}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="secondary">Cancel</Button>
            </DialogClose>
            <Button onClick={() => void save()} disabled={busy || value.trim() === ""}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
