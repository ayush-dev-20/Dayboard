"use client";

import { useEffect } from "react";
import { ErrorState } from "@/components/layout/error-state";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // The server already logged the details; the digest ties them to this screen.
    // The browser console is the one place a client component can leave a note; the digest is not content.
    // eslint-disable-next-line no-console
    console.error("Page error", error.digest);
  }, [error]);

  return <ErrorState onRetry={reset} digest={error.digest} />;
}
