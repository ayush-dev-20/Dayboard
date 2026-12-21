"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { runAction, type ActionResult } from "@/lib/actions";
import { auth } from "@/lib/auth";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { requireFreshSession, requireUser } from "@/lib/session";
import { deviceIdSchema, renameDeviceSchema } from "@/lib/validations/account";
import { cancelDeletion } from "@/modules/account/deletion";
import * as devices from "@/modules/account/devices";
import { requestExport, runExport } from "@/modules/account/export";
import { recordSecurityEvent, requestOrigin } from "@/modules/account/security";

// The account and device center (V3 feature 12). Every id from the browser is looked up together with the signed-in person.

const changed = () => revalidatePath("/settings/account");

export async function registerDevice(
  input: unknown,
): Promise<ActionResult<{ status: "ok" | "revoked"; linked: boolean }>> {
  return runAction("account.registerDevice", async () => {
    const user = await requireUser();
    const { deviceId } = deviceIdSchema.parse(input);
    const userAgent = (await headers()).get("user-agent");
    return devices.registerDevice(user.id, user.sessionId, deviceId, userAgent);
  });
}

export async function renameDevice(input: unknown): Promise<ActionResult> {
  return runAction("account.renameDevice", async () => {
    const user = await requireUser();
    const { deviceId, name } = renameDeviceSchema.parse(input);
    await devices.renameDevice(user.id, deviceId, name);
    changed();
  });
}

async function revokeSessionsOf(userId: string, deviceId: string, currentSessionId: string) {
  const requestHeaders = await headers();
  // The tokens never leave the server.
  for (const token of await devices.deviceSessionTokens(userId, deviceId, currentSessionId)) {
    await auth.api.revokeSession({ headers: requestHeaders, body: { token } });
  }
  return requestHeaders;
}

export async function signOutDevice(input: unknown): Promise<ActionResult> {
  return runAction("account.signOutDevice", async () => {
    const user = await requireUser();
    const { deviceId } = deviceIdSchema.parse(input);
    const requestHeaders = await revokeSessionsOf(user.id, deviceId, user.sessionId);
    await recordSecurityEvent(user.id, "SESSION_REVOKED", requestOrigin(requestHeaders));
    changed();
  });
}

/** Signs the device out, stops its notifications, and has it clear its local copy the next time it is used. */
export async function removeDevice(input: unknown): Promise<ActionResult> {
  return runAction("account.removeDevice", async () => {
    const user = await requireUser();
    const { deviceId } = deviceIdSchema.parse(input);
    if (await devices.isCurrentDevice(user.id, deviceId, user.sessionId)) {
      throw new AppError("CONFLICT", "That's this device. Use Sign out instead.");
    }
    requireFreshSession(user);
    const requestHeaders = await revokeSessionsOf(user.id, deviceId, user.sessionId);
    await devices.markDeviceRemoved(user.id, deviceId);
    await recordSecurityEvent(user.id, "DEVICE_REMOVED", requestOrigin(requestHeaders));
    changed();
  });
}

export async function forgetDevice(input: unknown): Promise<ActionResult> {
  return runAction("account.forgetDevice", async () => {
    const user = await requireUser();
    const { deviceId } = deviceIdSchema.parse(input);
    await devices.forgetDevice(user.id, deviceId);
    changed();
  });
}

export async function turnOffDeviceNotifications(input: unknown): Promise<ActionResult> {
  return runAction("account.turnOffDeviceNotifications", async () => {
    const user = await requireUser();
    const { deviceId } = deviceIdSchema.parse(input);
    await devices.turnOffDeviceNotifications(user.id, deviceId);
    changed();
  });
}

export async function startExport(): Promise<ActionResult> {
  return runAction("account.startExport", async () => {
    const user = await requireUser();
    requireFreshSession(user);
    const exportId = await requestExport(user.id);
    await recordSecurityEvent(user.id, "EXPORT_REQUESTED", requestOrigin(await headers()));
    // Built now where the host allows it. The job is there for when it doesn't, or if this fails.
    const inline = async () => {
      try {
        await runExport(user.id, exportId);
      } catch (error) {
        logger.warn("an export failed inline", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    };
    try {
      after(inline);
    } catch {
      // No request to hang it on (a test calling the action directly): the job does it.
    }
    changed();
  });
}

export async function keepAccount(): Promise<ActionResult> {
  return runAction("account.keepAccount", async () => {
    const user = await requireUser();
    await cancelDeletion(user.id, requestOrigin(await headers()));
    revalidatePath("/", "layout");
  });
}
