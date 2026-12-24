import { runDueBetween, Schedule, upcomingRuns } from "@diversify/shared";
import { formatDate, formatDateTime, timeUntil } from "@/lib/format";
import { getLocale, INTL_TAG } from "@/lib/i18n";
import { viewerZone, zoneCity } from "./time-zones";

const shown = (at: Date, timeZone: string, withDate: boolean): string =>
  new Intl.DateTimeFormat(INTL_TAG[getLocale()], {
    timeZone,
    weekday: "short",
    ...(withDate ? { day: "numeric", month: "short" } : {}),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);

/** The zone a schedule's times are in; null without a clock. */
export const zoneOfSchedule = (s: Schedule): string | null => (s.mode === "calendar" ? s.timeZone : s.mode === "interval" ? "UTC" : null);

/** The same moment by the clock of the schedule's zone, "Fri 09:00 Kyiv"; null when the viewer's clock shows the same. */
export function runInZone(at: Date, schedule: Schedule, viewer = viewerZone()): string | null {
  const zone = zoneOfSchedule(schedule);
  if (zone === null) return null;
  const there = shown(at, zone, false);
  return there === shown(at, viewer, false) ? null : `${there} ${zoneCity(zone)}`;
}

/** A strategy's next run: "in 4h · 18 Dec, 09:00", with a calendar's own zone when the viewer's clock differs. */
export function nextRunLine(iso: string, schedule: Schedule, now = Date.now()): string {
  const until = timeUntil(iso, now);
  const at = formatDateTime(iso);
  const zone = schedule.mode === "calendar" ? runInZone(new Date(iso), schedule) : null;
  // Far ahead "until" is a date itself, and one date is enough.
  const when = until === formatDate(iso) ? at : `${until} · ${at}`;
  return zone ? `${when} (${zone})` : when;
}

export interface RunPreview {
  /** The next run by the viewer's clock, "Fri, Dec 25, 09:00". */
  when: string;
  zone: string | null;
  /** A time of it has passed since the last buy: the pot is spent as soon as the engine sees this schedule. */
  due: boolean;
}

/** What to say of the form's schedule; null while it isn't whole, and without a clock. `since`: the strategy's last buy, if it is on. */
export function previewRun(schedule: Schedule, now: Date, since: string | null, viewer = viewerZone()): RunPreview | null {
  const parsed = Schedule.safeParse(schedule);
  if (!parsed.success) return null;
  const [at] = upcomingRuns(parsed.data, now, 1);
  if (!at) return null;
  return {
    when: shown(at, viewer, true),
    zone: runInZone(at, parsed.data, viewer),
    due: since !== null && runDueBetween(parsed.data, new Date(since), now),
  };
}
