import { Ban, CircleCheck, CircleMinus, CircleX, Clock, Hourglass, Loader } from "lucide-react";
import { cn } from "@/lib/utils";

// A run's status is always text with an icon, never colour alone (DESIGN.md). Red is kept for failures.
const STATUS = {
  QUEUED: { label: "Queued", icon: Clock, tone: "text-muted-foreground" },
  RUNNING: { label: "Running", icon: Loader, tone: "text-muted-foreground" },
  WAITING_APPROVAL: { label: "Waiting for approval", icon: Hourglass, tone: "text-foreground" },
  SUCCEEDED: { label: "Succeeded", icon: CircleCheck, tone: "text-foreground" },
  FAILED: { label: "Failed", icon: CircleX, tone: "text-destructive" },
  SKIPPED: { label: "Skipped", icon: CircleMinus, tone: "text-muted-foreground" },
  CANCELLED: { label: "Cancelled", icon: Ban, tone: "text-muted-foreground" },
  PENDING: { label: "Pending", icon: Clock, tone: "text-muted-foreground" },
  OK: { label: "Done", icon: CircleCheck, tone: "text-foreground" },
} as const;

export function StatusLabel({ status, className }: { status: string; className?: string }) {
  const s = STATUS[status as keyof typeof STATUS] ?? STATUS.PENDING;
  const Icon = s.icon;
  return (
    <span className={cn("inline-flex items-center gap-1.5 type-label-md", s.tone, className)}>
      <Icon className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden />
      {s.label}
    </span>
  );
}

export const statusLabel = (status: string) =>
  (STATUS[status as keyof typeof STATUS] ?? STATUS.PENDING).label;
