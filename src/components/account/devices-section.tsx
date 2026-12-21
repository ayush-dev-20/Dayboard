"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  forgetDevice,
  removeDevice,
  renameDevice,
  signOutDevice,
  turnOffDeviceNotifications,
} from "@/actions/account";
import { revokeOtherSessions, revokeSession } from "@/actions/settings";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import { ReauthNotice } from "@/components/settings/reauth-notice";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { ActionResult } from "@/lib/actions";

export type DeviceRow = {
  id: string;
  name: string;
  /** Preformatted on the server: "iPhone · Active 2 hours ago". */
  detail: string;
  current: boolean;
  sessionCount: number;
  notifications: boolean;
};

export type UnknownRow = { sessionId: string; label: string; detail: string; current: boolean };

type Props = { devices: DeviceRow[]; unknown: UnknownRow[] };

export function DevicesSection({ devices, unknown }: Props) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [needsRecentSignIn, setNeedsRecentSignIn] = useState(false);
  const [removing, setRemoving] = useState<DeviceRow | null>(null);
  const [pending, startTransition] = useTransition();
  const hasOthers =
    devices.some((d) => !d.current && d.sessionCount > 0) || unknown.some((u) => !u.current);

  function run(action: () => Promise<ActionResult>, success: string, done?: () => void) {
    setError(null);
    setNeedsRecentSignIn(false);
    startTransition(async () => {
      const result = await action();
      if (result.ok) {
        toast(success);
        done?.();
        router.refresh();
      } else if (result.error.code === "UNAUTHENTICATED") {
        setNeedsRecentSignIn(true);
      } else {
        setError(result.error.message);
      }
    });
  }

  return (
    <>
      {error ? <Alert className="mt-3">{error}</Alert> : null}
      {needsRecentSignIn ? (
        <ReauthNotice
          className="mt-3"
          message="For your security, sign in again before removing a device."
        />
      ) : null}
      <ul>
        {devices.map((device) => (
          <Device
            key={device.id}
            device={device}
            pending={pending}
            run={run}
            onRemove={() => setRemoving(device)}
          />
        ))}
        {unknown.map((session) => (
          <li key={session.sessionId} className={ROW}>
            <div className="min-w-0">
              <p className="type-body-md font-semibold text-foreground">
                {session.current ? "This device" : session.label}
              </p>
              <p className="type-body-sm text-muted-foreground">
                {session.current ? `${session.label} · ${session.detail}` : session.detail}
              </p>
            </div>
            {session.current ? null : (
              <Button
                variant="ghost"
                disabled={pending}
                onClick={() =>
                  run(() => revokeSession({ sessionId: session.sessionId }), "Signed out")
                }
              >
                Sign out
              </Button>
            )}
          </li>
        ))}
      </ul>
      {hasOthers ? (
        <Button
          variant="secondary"
          className="mt-4"
          disabled={pending}
          onClick={() => run(() => revokeOtherSessions(), "Signed out of other devices")}
        >
          Sign out all other devices
        </Button>
      ) : null}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={`Remove ${removing?.name ?? "this device"}?`}
        description="It is signed out, stops getting notifications, and clears its local copy the next time it is used. Anything not yet synced from it is lost."
        confirmLabel="Remove device"
        destructive
        pending={pending}
        onConfirm={() => {
          const target = removing;
          setRemoving(null);
          if (target) run(() => removeDevice({ deviceId: target.id }), "Device removed");
        }}
      />
    </>
  );
}

const ROW =
  "flex min-h-16 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border py-3";

function Device({
  device,
  pending,
  run,
  onRemove,
}: {
  device: DeviceRow;
  pending: boolean;
  run: (action: () => Promise<ActionResult>, success: string, done?: () => void) => void;
  onRemove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(device.name);
  const signedOut = device.sessionCount === 0;

  function save(event: React.FormEvent) {
    event.preventDefault();
    run(
      () => renameDevice({ deviceId: device.id, name }),
      "Device renamed",
      () => setEditing(false),
    );
  }

  return (
    <li className={ROW}>
      {editing ? (
        <form onSubmit={save} className="flex w-full flex-wrap items-center gap-2">
          <Input
            aria-label="Device name"
            autoFocus
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setEditing(false);
            }}
            className="min-w-0 flex-1"
          />
          <Button type="submit" disabled={pending || name.trim() === ""}>
            Save
          </Button>
          <Button type="button" variant="secondary" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </form>
      ) : (
        <>
          <div className="min-w-0 flex-1 basis-48">
            <p
              className={`type-body-md font-semibold break-words ${signedOut ? "text-muted-foreground" : "text-foreground"}`}
            >
              {device.name}
              {device.current ? (
                <span className="text-muted-foreground"> · This device</span>
              ) : null}
            </p>
            <p className="type-body-sm text-muted-foreground">
              {device.detail}
              {signedOut
                ? " · Signed out"
                : device.sessionCount > 1
                  ? ` · ${device.sessionCount} sessions`
                  : ""}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <label className="flex min-h-11 items-center gap-2 pr-2 type-body-sm text-muted-foreground">
              Notifications
              <Switch
                aria-label={`Notifications on ${device.name}`}
                checked={device.notifications}
                // Turning them on needs the browser's permission, which only that device can give.
                disabled={pending || !device.notifications}
                onCheckedChange={() =>
                  run(
                    () => turnOffDeviceNotifications({ deviceId: device.id }),
                    "Notifications off",
                  )
                }
              />
            </label>
            <Button
              variant="ghost"
              aria-label={`Rename ${device.name}`}
              disabled={pending}
              onClick={() => {
                setName(device.name);
                setEditing(true);
              }}
            >
              Rename
            </Button>
            {!device.current && !signedOut ? (
              <Button
                variant="ghost"
                aria-label={`Sign out ${device.name}`}
                disabled={pending}
                onClick={() => run(() => signOutDevice({ deviceId: device.id }), "Signed out")}
              >
                Sign out
              </Button>
            ) : null}
            {!device.current ? (
              signedOut && !device.notifications ? (
                <Button
                  variant="ghost"
                  aria-label={`Forget ${device.name}`}
                  disabled={pending}
                  onClick={() =>
                    run(() => forgetDevice({ deviceId: device.id }), "Device forgotten")
                  }
                >
                  Forget
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  aria-label={`Remove ${device.name}`}
                  disabled={pending}
                  onClick={onRemove}
                >
                  Remove
                </Button>
              )
            ) : null}
          </div>
        </>
      )}
    </li>
  );
}
