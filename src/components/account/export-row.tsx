"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { startExport } from "@/actions/account";
import { ReauthNotice } from "@/components/settings/reauth-notice";
import { SettingsRow } from "@/components/settings/settings-ui";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";

export type ExportState = {
  id: string;
  status: "QUEUED" | "RUNNING" | "READY" | "FAILED" | "EXPIRED";
  /** Preformatted on the server: "1.2 MB" and "21 Dec, 14:30". */
  size: string | null;
  until: string | null;
  /** True while the one-a-day limit still applies. */
  recent: boolean;
};

export function ExportRow({
  latest,
  available,
}: {
  latest: ExportState | null;
  available: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [needsRecentSignIn, setNeedsRecentSignIn] = useState(false);
  const [pending, startTransition] = useTransition();
  const working = latest?.status === "QUEUED" || latest?.status === "RUNNING";
  const limited = Boolean(latest?.recent) && latest?.status !== "FAILED";

  // While it is being made, look again every few seconds.
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(timer);
  }, [working, router]);

  function start() {
    setError(null);
    setNeedsRecentSignIn(false);
    startTransition(async () => {
      const result = await startExport();
      if (result.ok) router.refresh();
      else if (result.error.code === "UNAUTHENTICATED") setNeedsRecentSignIn(true);
      else setError(result.error.message);
    });
  }

  let status = "A ZIP of your notes, tasks, canvases, files and more.";
  if (!available) status = "Exports need file storage, which isn't set up here.";
  else if (working) status = "Being made. We'll email you when it's ready.";
  else if (latest?.status === "READY")
    status = `Ready (${latest.size}). Available until ${latest.until}.`;
  else if (latest?.status === "FAILED") status = "That one couldn't be made. Try again.";
  else if (latest?.status === "EXPIRED") status = "Your last export has expired.";

  return (
    <>
      {error ? <Alert className="mt-3">{error}</Alert> : null}
      {needsRecentSignIn ? (
        <ReauthNotice
          className="mt-3"
          message="For your security, sign in again before exporting your data."
        />
      ) : null}
      <SettingsRow
        title="Export your data"
        description={<span role="status">{status}</span>}
        stackOnPhone
      >
        <div className="flex flex-wrap items-center gap-2">
          {latest?.status === "READY" ? (
            <a
              href={`/api/account/export/${latest.id}`}
              download
              className={buttonVariants({ variant: "secondary" })}
            >
              Download
            </a>
          ) : null}
          {available && !working && !limited ? (
            <Button variant="secondary" disabled={pending} onClick={start}>
              {pending ? "Starting…" : "Export my data"}
            </Button>
          ) : null}
        </div>
      </SettingsRow>
    </>
  );
}
