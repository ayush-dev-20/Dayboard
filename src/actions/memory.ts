"use server";

import { revalidatePath } from "next/cache";
import { runAction, type ActionResult } from "@/lib/actions";
import { requireUser } from "@/lib/session";
import {
  addMemorySchema,
  listMemoriesSchema,
  memoryIdSchema,
  rememberFromChatSchema,
  setMemoryPreferencesSchema,
  updateMemorySchema,
} from "@/lib/validations/memory";
import {
  addMemory,
  dismissSuggestion,
  forgetAllMemories,
  forgetMemory,
  getMemory,
  keepSuggestion,
  listMemories,
  memoryUsage,
  rememberFromChat as rememberFromChatService,
  setMemoryPrefs,
  updateMemory as updateMemoryService,
  type MemoryPrefs,
  type MemoryView,
} from "@/modules/memory/service";

// Server Actions of memory controls (V3 feature 10 §5). Each takes the person from the session, never from the client.

function refresh() {
  revalidatePath("/settings/memory");
}

export async function addMemoryAction(
  input: unknown,
): Promise<ActionResult<{ id: string; merged: boolean }>> {
  return runAction("memory.add", async () => {
    const user = await requireUser();
    const out = await addMemory(user.id, addMemorySchema.parse(input));
    refresh();
    return out;
  });
}

export async function updateMemoryAction(input: unknown): Promise<ActionResult> {
  return runAction("memory.update", async () => {
    const user = await requireUser();
    const { id, ...patch } = updateMemorySchema.parse(input);
    await updateMemoryService(user.id, id, patch);
    refresh();
  });
}

export async function forgetMemoryAction(input: unknown): Promise<ActionResult> {
  return runAction("memory.forget", async () => {
    const user = await requireUser();
    await forgetMemory(user.id, memoryIdSchema.parse(input).id);
    refresh();
  });
}

export async function forgetAllMemoriesAction(): Promise<ActionResult<{ forgotten: number }>> {
  return runAction("memory.forgetAll", async () => {
    const user = await requireUser();
    const forgotten = await forgetAllMemories(user.id);
    refresh();
    return { forgotten };
  });
}

export async function setMemoryPreferencesAction(
  input: unknown,
): Promise<ActionResult<MemoryPrefs>> {
  return runAction("memory.setPreferences", async () => {
    const user = await requireUser();
    const out = await setMemoryPrefs(user.id, setMemoryPreferencesSchema.parse(input));
    refresh();
    // The app layout carries the on/off flag for "Remember this".
    revalidatePath("/", "layout");
    return out;
  });
}

export async function keepSuggestionAction(input: unknown): Promise<ActionResult> {
  return runAction("memory.keepSuggestion", async () => {
    const user = await requireUser();
    await keepSuggestion(user.id, memoryIdSchema.parse(input).id);
    refresh();
  });
}

export async function dismissSuggestionAction(input: unknown): Promise<ActionResult> {
  return runAction("memory.dismissSuggestion", async () => {
    const user = await requireUser();
    await dismissSuggestion(user.id, memoryIdSchema.parse(input).id);
    refresh();
  });
}

/** "Remember this" on a chat message: the person's own click, after a confirm card with the text they can edit. */
export async function rememberFromChatAction(
  input: unknown,
): Promise<ActionResult<{ id: string; merged: boolean }>> {
  return runAction("memory.rememberFromChat", async () => {
    const user = await requireUser();
    const out = await rememberFromChatService(user.id, rememberFromChatSchema.parse(input));
    refresh();
    return out;
  });
}

export async function listMemoriesAction(input: unknown = {}): Promise<ActionResult<MemoryView[]>> {
  return runAction("memory.list", async () => {
    const user = await requireUser();
    return listMemories(user.id, listMemoriesSchema.parse(input));
  });
}

export async function getMemoryAction(input: unknown): Promise<ActionResult<MemoryView>> {
  return runAction("memory.get", async () => {
    const user = await requireUser();
    return getMemory(user.id, memoryIdSchema.parse(input).id);
  });
}

export async function memoryUsageAction() {
  return runAction("memory.usage", async () => {
    const user = await requireUser();
    return memoryUsage(user.id);
  });
}
