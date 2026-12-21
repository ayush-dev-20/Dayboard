import { deviceLabel as shortLabel } from "../notifications/device-label";

// Pure rules of the account and device center (V3 feature 12). No database, no network.

export const DELETION_GRACE_DAYS = 7;
export const EXPORT_LIFETIME_HOURS = 24;
/** Attached files put into one export, in total. The rest are listed in README.txt (ADR 0023). */
export const EXPORT_FILES_CAP_BYTES = 200 * 1024 * 1024;
export const SECURITY_EVENT_DAYS = 90;
export const DEVICE_NAME_MAX = 60;
export const DEVICE_LABEL_MAX = 80;
export const RENAMES_PER_HOUR = 30;
export const DELETION_REQUESTS_PER_DAY = 3;
export const MAX_DEVICES = 50;

/** "Safari on iPhone". Never the raw user-agent. */
export function deviceLabel(userAgent: string | null | undefined): string {
  return shortLabel(userAgent).slice(0, DEVICE_LABEL_MAX);
}

/**
 * An address cut down to where it came from, roughly: IPv4 as `a.b.c.0`, IPv6 as its first 48 bits. Enough to recognise a
 * sign-in, not to find anyone. Anything that is not an address gives null.
 */
export function ipPrefix(ip: string | null | undefined): string | null {
  const text = (ip ?? "").trim().toLowerCase();
  if (!text) return null;
  // IPv4, also the mapped form ::ffff:a.b.c.d.
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (v4) {
    const parts = v4.slice(1).map(Number);
    return parts.every((n) => n <= 255) ? `${parts[0]}.${parts[1]}.${parts[2]}.0` : null;
  }
  if (!/^[0-9a-f:]+$/.test(text) || !text.includes(":")) return null;
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves[1] ? halves[1].split(":") : [];
  const gap = halves.length === 2 ? 8 - head.length - tail.length : 0;
  const groups = [...head, ...Array<string>(Math.max(0, gap)).fill("0"), ...tail];
  if (groups.length !== 8 || groups.some((g) => g.length > 4)) return null;
  return `${groups
    .slice(0, 3)
    .map((g) => Number.parseInt(g || "0", 16).toString(16))
    .join(":")}::`;
}

export function deletionDate(requestedAt: Date): Date {
  return new Date(requestedAt.getTime() + DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000);
}

/**
 * A file or folder name that is safe inside a ZIP on any system: no separators, no `..`, no control characters, no name
 * Windows refuses, at most 80 characters. Never empty.
 */
export function safeName(input: string, fallback = "untitled"): string {
  const cleaned = input
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 80)
    .replace(/[. ]+$/, "");
  if (!cleaned) return fallback;
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned) ? `_${cleaned}` : cleaned;
}

/** Makes a path unique among those already taken, compared without case (as macOS and Windows do). */
export function uniquePath(path: string, taken: Set<string>): string {
  const dot = path.lastIndexOf(".");
  const slash = path.lastIndexOf("/");
  const stem = dot > slash + 1 ? path.slice(0, dot) : path;
  const extension = dot > slash + 1 ? path.slice(dot) : "";
  let candidate = path;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${extension}`;
  taken.add(candidate.toLowerCase());
  return candidate;
}

/** Which files go into an export: in order, while they fit under the cap. */
export function planFiles<T extends { size: number }>(
  files: readonly T[],
  cap: number = EXPORT_FILES_CAP_BYTES,
): { included: T[]; skipped: T[] } {
  const included: T[] = [];
  const skipped: T[] = [];
  let total = 0;
  for (const file of files) {
    if (total + file.size <= cap) {
      total += file.size;
      included.push(file);
    } else skipped.push(file);
  }
  return { included, skipped };
}

/** The YAML block at the top of an exported note. Values are JSON strings, which YAML reads. */
export function frontMatter(fields: Record<string, string | string[] | null | undefined>): string {
  const lines = Object.entries(fields)
    .filter(([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && v.length === 0))
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
  return `---\n${lines.join("\n")}\n---\n\n`;
}
