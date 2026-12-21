"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { registerDevice } from "@/actions/account";
import { wipeAllAssistantData } from "@/components/assistant/threads";
import { useWorkspace } from "@/components/workspace/workspace-context";
import { deleteLocalDatabase } from "@/lib/local/db";
import { forgetPushDeviceId, pushDeviceId } from "@/lib/notifications/client";
import { clearWorkerCaches } from "@/lib/pwa/clear-caches";
import { wipeRecordings } from "@/lib/voice/client/local-store";

const MARK = "dayboard:device-registered";
const EVERY_MS = 60 * 60 * 1000;

/**
 * Tells the server which device this browser is (V3 feature 12 §3), at most once an hour in a tab and again after signing
 * in. If the person removed this device from another one, its local copy is cleared here and it starts as a new device.
 * Renders nothing.
 */
export function DeviceRegistrar({ sessionKey }: { sessionKey: string }) {
  const { userId } = useWorkspace();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const [key, at] = (sessionStorage.getItem(MARK) ?? "").split("|");
        if (key === sessionKey && Date.now() - Number(at) < EVERY_MS) return;
      } catch {
        // No session storage: register each time.
      }
      const result = await registerDevice({ deviceId: pushDeviceId() });
      if (cancelled || !result.ok) return;
      if (result.data.status === "revoked") {
        await Promise.allSettled([
          deleteLocalDatabase(userId),
          wipeRecordings(userId),
          clearWorkerCaches(),
        ]);
        wipeAllAssistantData();
        forgetPushDeviceId();
        await registerDevice({ deviceId: pushDeviceId() });
        window.location.reload();
        return;
      }
      try {
        sessionStorage.setItem(MARK, `${sessionKey}|${Date.now()}`);
      } catch {
        // Nothing to remember it in.
      }
      // The account page was drawn before this browser was known.
      if (result.data.linked && pathname === "/settings/account") router.refresh();
    };
    // Offline, or the server is unreachable: the next visit tries again.
    void run().catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // The path only decides whether to redraw; moving around must not register again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey, userId]);

  return null;
}
