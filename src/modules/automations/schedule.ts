import { addDays, weekdayIndex } from "@/lib/dates/calendar";
import { dueInstant, getUserToday } from "@/lib/dates/today";
import type { ScheduleConfig } from "./definitions";

// When a schedule automation fires (V3 feature 08 §4). Pure: the person's time zone is the only input. A window is a local
// date and time ("2026-03-30T09:00"), so a daylight-saving change moves the instant but never doubles or drops a day. A window
// is the key that makes a schedule fire once, however many workers scan.

/** A window starting more than this long ago is not replayed (a worker that was down). */
export const MISSED_WINDOW_MS = 60 * 60 * 1000;

const midnight = (timezone: string) => ({ timezone, startOfDay: "00:00" });

/** The person's calendar date (midnight to midnight, not their start-of-day) at this instant. */
export function localDateOf(at: Date, timezone: string): string {
  return getUserToday(midnight(timezone), at);
}

function matches(config: ScheduleConfig, date: string): boolean {
  if (config.frequency === "DAILY") return true;
  return weekdayIndex(date) + 1 === (config.weekday ?? 1);
}

/** The first window strictly after `after`: its instant and its key. */
export function nextWindow(
  config: ScheduleConfig,
  timezone: string,
  after: Date,
): { at: Date; window: string } {
  let date = localDateOf(after, timezone);
  for (let i = 0; i < 9; i++) {
    if (matches(config, date)) {
      const at = dueInstant(date, config.time, timezone);
      if (at.getTime() > after.getTime()) return { at, window: `${date}T${config.time}` };
    }
    date = addDays(date, 1);
  }
  throw new Error("No next window found");
}

/** The window an instant belongs to. */
export function windowKey(config: ScheduleConfig, timezone: string, at: Date): string {
  return `${localDateOf(at, timezone)}T${config.time}`;
}

/** True when a window that began at `windowAt` is too old to run at `now`. */
export function isMissed(windowAt: Date, now: Date): boolean {
  return now.getTime() - windowAt.getTime() > MISSED_WINDOW_MS;
}

/** Rate caps (V3 feature 08 §5): the most runs one automation may start. */
export const RATE_CAP_PER_HOUR = 60;
export const RATE_CAP_PER_DAY = 500;

export function overRateCap(lastHour: number, lastDay: number): boolean {
  return lastHour >= RATE_CAP_PER_HOUR || lastDay >= RATE_CAP_PER_DAY;
}

/** Five failed runs in a row switch an automation off. */
export const FAILURE_LIMIT = 5;
