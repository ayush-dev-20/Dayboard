import { sql } from "drizzle-orm";
import {
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
  check,
} from "drizzle-orm/pg-core";
// Relative imports: drizzle-kit loads this file without the `@/` alias.
import { uuidv7 } from "../../lib/ids";
import { session, user } from "./auth";

// Account and device center (V3 feature 12, docs/decisions/0023). Better Auth's tables are not altered; these sit beside them.

export const SECURITY_EVENT_KINDS = [
  "SIGN_IN",
  "SESSION_REVOKED",
  "OTHERS_REVOKED",
  "PASSWORD_CHANGED",
  "EMAIL_CHANGED",
  "PROVIDER_LINKED",
  "PROVIDER_UNLINKED",
  "DEVICE_REMOVED",
  "EXPORT_REQUESTED",
  "EXPORT_DOWNLOADED",
  "DELETE_REQUESTED",
  "DELETE_CANCELLED",
] as const;
export type SecurityEventKind = (typeof SECURITY_EVENT_KINDS)[number];

export const EXPORT_STATUSES = ["QUEUED", "RUNNING", "READY", "FAILED", "EXPIRED"] as const;
export type ExportStatus = (typeof EXPORT_STATUSES)[number];

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
const at = (name: string) => timestamp(name, { withTimezone: true });

// The id is made by the browser (the same one push uses). It is a label, never a credential. The key is (person, id), so
// one person can never take over or see another's row by sending its id.
export const devices = pgTable(
  "devices",
  {
    id: uuid("id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    platform: text("platform").notNull(),
    firstSeenAt: at("first_seen_at").notNull().defaultNow(),
    lastSeenAt: at("last_seen_at").notNull().defaultNow(),
    revokedAt: at("revoked_at"),
    // The rename limit (30 an hour) lives with the row it limits.
    renameWindowAt: at("rename_window_at"),
    renameCount: integer("rename_count").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.id] }),
    check("devices_name_length", sql`char_length(${t.name}) between 1 and 60`),
  ],
);

export const sessionDevices = pgTable(
  "session_devices",
  {
    sessionId: uuid("session_id")
      .primaryKey()
      .references(() => session.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id").notNull(),
  },
  (t) => [index("session_devices_device_idx").on(t.userId, t.deviceId)],
);

export const securityEvents = pgTable(
  "security_events",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    // Preformatted ("Safari on iPhone"), never the raw user-agent.
    deviceLabel: text("device_label"),
    // Truncated address: enough to recognise a sign-in, not to locate anyone.
    ipPrefix: text("ip_prefix"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("security_events_user_idx").on(t.userId, t.createdAt.desc()),
    check("security_events_kind", sql`${t.kind} in (${list(SECURITY_EVENT_KINDS)})`),
    check("security_events_label_length", sql`char_length(${t.deviceLabel}) <= 80`),
  ],
);

export const dataExports = pgTable(
  "data_exports",
  {
    id: uuid("id")
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("QUEUED"),
    objectKey: text("object_key"),
    sizeBytes: integer("size_bytes"),
    errorCode: text("error_code"),
    requestedAt: at("requested_at").notNull().defaultNow(),
    readyAt: at("ready_at"),
    expiresAt: at("expires_at"),
    downloadCount: integer("download_count").notNull().default(0),
  },
  (t) => [
    index("data_exports_user_idx").on(t.userId, t.requestedAt.desc()),
    check("data_exports_status", sql`${t.status} in (${list(EXPORT_STATUSES)})`),
  ],
);

export const pendingDeletions = pgTable("pending_deletions", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  requestedAt: at("requested_at").notNull().defaultNow(),
  executeAfter: at("execute_after").notNull(),
  cancelledAt: at("cancelled_at"),
  // Set when the sweep claims the row: from then on it can no longer be cancelled.
  startedAt: at("started_at"),
});

// Deliberately no user id, email or name, and no foreign key: it survives the user row and holds no personal data.
export const deletionLedger = pgTable("deletion_ledger", {
  id: uuid("id")
    .primaryKey()
    .$defaultFn(() => uuidv7()),
  deletedAt: at("deleted_at").notNull().defaultNow(),
  reason: text("reason").notNull().default("USER_REQUEST"),
});
