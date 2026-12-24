import { type CalendarSchedule, MAX_EVERY_N, MAX_RUN_TIMES, Schedule } from "@diversify/shared";
import { tNow } from "@/lib/i18n";
import type { DraftErrors, StrategyDraft } from "./strategy-draft";

/** A schedule on several days or times, or in a time zone, as the strategy form edits it. Text only, like the rest of the draft. */
export interface CalendarDraft {
  calEvery: CalendarSchedule["every"];
  /** "HH:MM" by the clock of calZone. */
  calTimes: string[];
  /** "0" (Sunday) to "6". */
  calWeekdays: string[];
  /** "1" to "31". */
  calMonthDays: string[];
  /** Every Nth day or week. */
  calEveryN: string;
  /** YYYY-MM-DD, what every Nth is counted from. */
  calAnchor: string;
  calZone: string;
}

export const CALENDAR_FIELDS = [
  "calEvery",
  "calTimes",
  "calWeekdays",
  "calMonthDays",
  "calEveryN",
  "calAnchor",
  "calZone",
] as const satisfies readonly (keyof CalendarDraft)[];

export const emptyCalendar = (): CalendarDraft => ({
  calEvery: "day",
  calTimes: ["12:00"],
  calWeekdays: ["1"],
  calMonthDays: ["1"],
  calEveryN: "1",
  calAnchor: "",
  calZone: "UTC",
});

/** The form of a saved schedule; the defaults for one that is no calendar. */
export function calendarDraft(s: Schedule): CalendarDraft {
  const d = emptyCalendar();
  if (s.mode !== "calendar") return d;
  return {
    calEvery: s.every,
    calTimes: s.times,
    calWeekdays: s.weekdays?.map(String) ?? d.calWeekdays,
    calMonthDays: s.monthDays?.map(String) ?? d.calMonthDays,
    calEveryN: String(s.everyN ?? 1),
    calAnchor: s.anchorDate ?? "",
    calZone: s.timeZone,
  };
}

/** What the form asks for, as it is typed: complete only when `calendarErrors` finds nothing. */
export function calendarOf(d: CalendarDraft): CalendarSchedule {
  const n = d.calEvery === "month" ? 1 : Number(d.calEveryN);
  return {
    mode: "calendar",
    every: d.calEvery,
    times: d.calTimes,
    timeZone: d.calZone,
    ...(d.calEvery === "week" ? { weekdays: d.calWeekdays.map(Number) } : {}),
    ...(d.calEvery === "month" ? { monthDays: d.calMonthDays.map(Number) } : {}),
    ...(n === 1 ? {} : { everyN: n, anchorDate: d.calAnchor }),
  };
}

/** The simple form's schedule carried over, so that opening the longer one changes nothing yet. */
export function toCalendar(d: StrategyDraft): Partial<StrategyDraft> {
  return { ...emptyCalendar(), scheduleMode: "calendar", calEvery: d.every === "week" ? "week" : "day", calTimes: [d.atUtc], calWeekdays: [d.weekday] };
}

/** The next free time for a new row: an hour after the latest, so that it isn't refused as listed twice. */
export function anotherTime(times: readonly string[]): string {
  const latest = Math.max(-1, ...times.map((t) => Number(t.slice(0, 2)) || 0));
  for (let i = 1; i <= 24; i++) {
    const time = `${String((latest + i) % 24).padStart(2, "0")}:00`;
    if (!times.includes(time)) return time;
  }
  return "12:00";
}

const FIELD_OF: Record<string, keyof CalendarDraft> = {
  times: "calTimes",
  weekdays: "calWeekdays",
  monthDays: "calMonthDays",
  everyN: "calEveryN",
  anchorDate: "calAnchor",
  timeZone: "calZone",
};

/** The first thing wrong with each field, by the shared schema's own rules, in the panel's words. */
export function calendarErrors(d: CalendarDraft): DraftErrors {
  const words: Record<keyof CalendarDraft, string> = {
    calEvery: tNow("strategies.errors.checkForm"),
    calTimes: tNow(d.calTimes.length > MAX_RUN_TIMES ? "strategies.errors.calTooMany" : "strategies.errors.calTimes", { max: MAX_RUN_TIMES }),
    calWeekdays: tNow("strategies.errors.calDays"),
    calMonthDays: tNow("strategies.errors.calDays"),
    calEveryN: tNow("strategies.errors.calEveryN", { max: d.calEvery === "week" ? MAX_EVERY_N.week : MAX_EVERY_N.day }),
    calAnchor: tNow("strategies.errors.anchor"),
    calZone: tNow("strategies.errors.calZone"),
  };
  const errors: DraftErrors = {};
  const parsed = Schedule.safeParse(calendarOf(d));
  for (const issue of parsed.error?.issues ?? []) {
    const field = FIELD_OF[String(issue.path[0])] ?? "calEvery";
    errors[field] = words[field];
  }
  return errors;
}
