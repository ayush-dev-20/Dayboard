import type { SecurityEventKind } from "@/db/schema";

const LABELS: Record<SecurityEventKind, string> = {
  SIGN_IN: "Signed in",
  SESSION_REVOKED: "A device was signed out",
  OTHERS_REVOKED: "All other devices were signed out",
  PASSWORD_CHANGED: "Password changed",
  EMAIL_CHANGED: "Email address changed",
  PROVIDER_LINKED: "A sign-in method was added",
  PROVIDER_UNLINKED: "A sign-in method was removed",
  DEVICE_REMOVED: "A device was removed",
  EXPORT_REQUESTED: "Data export requested",
  EXPORT_DOWNLOADED: "Data export downloaded",
  DELETE_REQUESTED: "Account deletion requested",
  DELETE_CANCELLED: "Account deletion cancelled",
};

export type ActivityRow = { id: string; kind: string; detail: string };

export function SecurityActivity({ events }: { events: ActivityRow[] }) {
  if (events.length === 0) {
    return (
      <p className="border-b border-border py-3 type-body-sm text-muted-foreground">
        Nothing yet. Sign-ins and changes to your account show up here.
      </p>
    );
  }
  return (
    <ul>
      {events.map((event) => (
        <li key={event.id} className="border-b border-border py-2.5">
          <p className="type-body-md text-foreground">
            {LABELS[event.kind as SecurityEventKind] ?? event.kind}
          </p>
          <p className="type-body-sm text-muted-foreground">{event.detail}</p>
        </li>
      ))}
    </ul>
  );
}
