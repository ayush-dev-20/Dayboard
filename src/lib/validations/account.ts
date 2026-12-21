import { z } from "zod";
import { DEVICE_NAME_MAX } from "@/lib/account/pure";

export const deviceIdSchema = z.object({ deviceId: z.uuid() });

export const renameDeviceSchema = z.object({
  deviceId: z.uuid(),
  name: z
    .string()
    .trim()
    .min(1, "Give the device a name.")
    .max(DEVICE_NAME_MAX, `Keep it under ${DEVICE_NAME_MAX} characters.`),
});
