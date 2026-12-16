"use server";

import { revalidatePath } from "next/cache";
import { runAction, type ActionResult } from "@/lib/actions";
import type { MentionableDTO, ThreadDTO, ThreadsDTO } from "@/lib/comments/dto";
import { requireUser } from "@/lib/session";
import {
  commentIdSchema,
  createTaskFromThreadSchema,
  createThreadSchema,
  editCommentSchema,
  listMentionableSchema,
  listThreadsSchema,
  markReadSchema,
  replyToThreadSchema,
  threadIdSchema,
} from "@/lib/validations/comments";
import * as notifications from "@/modules/comments/notifications";
import * as comments from "@/modules/comments/service";

// Who is asking -> is the input valid -> the service checks the person against the item. Nothing here trusts an id from the
// client. No page is revalidated: the panel refreshes its own list (V3 feature 06 §6).

export async function listThreads(input: unknown): Promise<ActionResult<ThreadsDTO>> {
  return runAction("comments.list", async () => {
    const user = await requireUser();
    const { targetType, targetId } = listThreadsSchema.parse(input);
    return comments.listThreads(user.id, targetType, targetId);
  });
}

export async function getThread(input: unknown): Promise<ActionResult<ThreadDTO>> {
  return runAction("comments.get", async () => {
    const user = await requireUser();
    return comments.getThread(user.id, threadIdSchema.parse(input).id);
  });
}

export async function createThread(input: unknown): Promise<ActionResult<ThreadDTO>> {
  return runAction("comments.createThread", async () => {
    const user = await requireUser();
    return comments.createThread(user.id, createThreadSchema.parse(input));
  });
}

export async function replyToThread(input: unknown): Promise<ActionResult<ThreadDTO>> {
  return runAction("comments.reply", async () => {
    const user = await requireUser();
    return comments.replyToThread(user.id, replyToThreadSchema.parse(input));
  });
}

export async function editComment(input: unknown): Promise<ActionResult<ThreadDTO>> {
  return runAction("comments.edit", async () => {
    const user = await requireUser();
    return comments.editComment(user.id, editCommentSchema.parse(input));
  });
}

/** The thread, or null when deleting the last comment removed it. */
export async function deleteComment(input: unknown): Promise<ActionResult<ThreadDTO | null>> {
  return runAction("comments.delete", async () => {
    const user = await requireUser();
    return comments.deleteComment(user.id, commentIdSchema.parse(input).id);
  });
}

export async function resolveThread(input: unknown): Promise<ActionResult<ThreadDTO>> {
  return runAction("comments.resolve", async () => {
    const user = await requireUser();
    return comments.resolveThread(user.id, threadIdSchema.parse(input).id);
  });
}

export async function reopenThread(input: unknown): Promise<ActionResult<ThreadDTO>> {
  return runAction("comments.reopen", async () => {
    const user = await requireUser();
    return comments.reopenThread(user.id, threadIdSchema.parse(input).id);
  });
}

export async function listMentionable(input: unknown): Promise<ActionResult<MentionableDTO[]>> {
  return runAction("comments.mentionable", async () => {
    const user = await requireUser();
    const { targetType, targetId, query } = listMentionableSchema.parse(input);
    return comments.listMentionable(user.id, targetType, targetId, query);
  });
}

export async function createTaskFromThread(input: unknown): Promise<ActionResult<ThreadDTO>> {
  return runAction("comments.createTask", async () => {
    const user = await requireUser();
    const result = await comments.createTaskFromThread(
      user.id,
      createTaskFromThreadSchema.parse(input),
    );
    revalidatePath("/tasks", "layout");
    return result;
  });
}

// --- the notification centre -------------------------------------------------------------------------------------------

export async function listNotifications(): Promise<ActionResult<notifications.NotificationDTO[]>> {
  return runAction("notifications.list", async () => {
    const user = await requireUser();
    return notifications.listNotifications(user.id);
  });
}

export async function markNotificationsRead(input: unknown): Promise<ActionResult> {
  return runAction("notifications.markRead", async () => {
    const user = await requireUser();
    const values = markReadSchema.parse(input);
    await notifications.markRead(user.id, values);
  });
}
