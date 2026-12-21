"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { keepAccount } from "@/actions/account";
import { Button } from "@/components/ui/button";

/** Shown on every page while the account is waiting to be deleted. `date` is preformatted on the server. */
export function DeletionBanner({ date }: { date: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function keep() {
    setError(null);
    startTransition(async () => {
      const result = await keepAccount();
      if (result.ok) {
        toast("Your account is staying");
        router.refresh();
      } else setError(result.error.message);
    });
  }

  return (
    <div
      role="region"
      aria-label="Account deletion"
      className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive bg-card px-4 py-3"
    >
      <p className="type-body-md text-foreground">
        Your account and everything in it will be deleted on <strong>{date}</strong>.
        {error ? <span className="block text-destructive">{error}</span> : null}
      </p>
      <Button variant="secondary" disabled={pending} onClick={keep}>
        {pending ? "Cancelling…" : "Cancel deletion"}
      </Button>
    </div>
  );
}
