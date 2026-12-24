import { z } from "zod";

/**
 * When a strategy's pot is spent, and the one calculation of when that is (ADR 0021). A schedule decides only when: never how much of
 * the pot, nor at what price. Pure: the engine, the panel's preview and agent tools all ask `nextRunAfter`.
 */

const DAY_MS = 86_400_000;
/** 0 = Sunday … 6 = Saturday. */
const Weekday = z.number().int().min(0).max(6);
/** 24 a day is as often as every hour. */
export const MAX_RUN_TIMES = 24;
/** The longest step, by unit: a year. */
export const MAX_EVERY_N = { day: 365, week: 52 } as const;

/** Whether this machine's time zone data knows an IANA name. A plain offset ("+03:00") is no zone: it has no daylight saving. */
export function isTimeZone(name: string): boolean {
  if (!/^[A-Za-z][\w+\-/]*$/.test(name)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** The day number (days since 1970-01-01) of "YYYY-MM-DD"; null when there is no such day. */
function dayNumber(date: string): number | null {
  const ms = Date.parse(`${date}T00:00:00Z`);
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== date ? null : ms / DAY_MS;
}

const distinct = (list: readonly unknown[]) => new Set(list).size === list.length;

/** The first form, unchanged: one time of day in UTC, one weekday. */
const IntervalSchedule = z.object({
  mode: z.literal("interval"),
  every: z.enum(["hour", "day", "week"]),
  /** "HH:MM" UTC for day/week. */
  atUtc: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .default("12:00"),
  /** 0 = Sunday … 6 = Saturday, for week. */
  weekday: Weekday.default(1),
});

/** Days and times on a calendar, by the wall clock of a time zone. The descriptions are what an agent and the terminal's form read. */
const CalendarSchedule = z
  .strictObject({
    mode: z.literal("calendar"),
    every: z.enum(["day", "week", "month"]),
    times: z
      .array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected a time as "HH:MM"'))
      .min(1)
      .max(MAX_RUN_TIMES)
      .refine(distinct, "The same time is listed twice")
      .describe('Times of day by the clock of timeZone, "HH:MM", 1 to 24 of them.'),
    timeZone: z
      .string()
      .max(64)
      .refine(isTimeZone, 'Unknown time zone: use an IANA name such as "Europe/Kyiv"')
      .default("UTC")
      .describe('An IANA name, for example "Europe/Kyiv" (UTC when left out). Daylight saving is followed.'),
    weekdays: z
      .array(Weekday)
      .min(1)
      .max(7)
      .refine(distinct, "The same weekday is listed twice")
      .optional()
      .describe('With every "week", required: the days, 0 = Sunday to 6 = Saturday.'),
    monthDays: z
      .array(z.number().int().min(1).max(31))
      .min(1)
      .max(31)
      .refine(distinct, "The same day is listed twice")
      .optional()
      .describe('With every "month", required: 1 to 31. In a shorter month a day it doesn\'t have is its last day, so 31 is the last day of every month.'),
    everyN: z
      .number()
      .int()
      .min(1)
      .max(MAX_EVERY_N.day)
      .optional()
      .describe('With every "day" or "week": only every Nth one (up to 365 days or 52 weeks). Needs anchorDate.'),
    anchorDate: z
      .string()
      .regex(/^20\d{2}-\d{2}-\d{2}$/, 'Expected a date as "YYYY-MM-DD"')
      .refine((d) => dayNumber(d) !== null, "There is no such date")
      .optional()
      .describe(
        '"YYYY-MM-DD", what everyN is counted from, in both directions: a day it runs on, or any day of a week (Monday to Sunday) it runs in. Not a start date.',
      ),
  })
  .superRefine((s, ctx) => {
    const refuse = (field: keyof typeof s, message: string) => ctx.addIssue({ code: "custom", path: [field], message });
    if (s.every === "week" && !s.weekdays) refuse("weekdays", 'every "week" needs weekdays (0 = Sunday to 6 = Saturday)');
    if (s.every !== "week" && s.weekdays) refuse("weekdays", 'weekdays go with every "week"');
    if (s.every === "month" && !s.monthDays) refuse("monthDays", 'every "month" needs monthDays (1 to 31; 31 is the last day of any month)');
    if (s.every !== "month" && s.monthDays) refuse("monthDays", 'monthDays go with every "month"');
    const n = s.everyN ?? 1;
    if (s.every === "month" && s.everyN !== undefined) refuse("everyN", 'everyN goes with every "day" or "week"');
    if (s.every === "week" && n > MAX_EVERY_N.week) refuse("everyN", `At most every ${MAX_EVERY_N.week} weeks`);
    if (n > 1 && !s.anchorDate) refuse("anchorDate", "everyN needs anchorDate, a date to count from");
    if (n === 1 && s.anchorDate) refuse("anchorDate", "anchorDate is only what everyN above 1 is counted from, not a start date");
  });
export type CalendarSchedule = z.infer<typeof CalendarSchedule>;

/**
 * When accumulated deposits are spent. Every deposit first lands in the strategy's pot; per_deposit spends it right away, interval
 * and calendar spend it on a clock, threshold once it is big enough. minBatchUsd and maxFeePct of the strategy apply to all modes.
 */
export const Schedule = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("per_deposit") }),
  IntervalSchedule,
  CalendarSchedule,
  z.object({ mode: z.literal("threshold"), minBatchUsd: z.number().positive() }),
]);
export type Schedule = z.infer<typeof Schedule>;
export type IntervalSchedule = z.infer<typeof IntervalSchedule>;

const CALENDAR_ONLY = ["times", "timeZone", "weekdays", "monthDays", "everyN", "anchorDate"] as const;

/**
 * A schedule as somebody sends it. `interval` drops the fields it doesn't know, as it always did, but a calendar's are refused there:
 * dropped in silence, "Monday and Thursday at 9 in Kyiv" would buy on Monday at 12:00 UTC.
 */
export const ScheduleInput = z.preprocess((value, ctx) => {
  if (typeof value !== "object" || value === null || !("mode" in value) || value.mode !== "interval") return value;
  for (const field of CALENDAR_ONLY)
    if (field in value) ctx.addIssue({ code: "custom", path: [field], message: `${field} goes with mode "calendar"`, input: value });
  return value;
}, Schedule);

// ---------- When it runs ----------

const clocks = new Map<string, Intl.DateTimeFormat>();

function clockOf(timeZone: string): Intl.DateTimeFormat {
  let clock = clocks.get(timeZone);
  if (!clock) {
    clock = new Intl.DateTimeFormat("en-US", {
      timeZone,
      calendar: "gregory",
      numberingSystem: "latn",
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    clocks.set(timeZone, clock);
  }
  return clock;
}

/** How far the zone's wall clock is ahead of UTC at `ms`, in milliseconds. */
function offsetAt(timeZone: string, ms: number): number {
  if (timeZone === "UTC") return 0;
  const p: Record<string, number> = {};
  for (const { type, value } of clockOf(timeZone).formatToParts(ms)) p[type] = Number(value);
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - Math.floor(ms / 1000) * 1000;
}

/**
 * The first instant at which the zone's clock shows `wall` or later (`wall`: the clock's reading, written as if it were UTC). That is
 * one rule for both changes of the clock: a time that doesn't exist runs at the moment the clock jumps over it, a time that happens
 * twice runs the first time. It never goes back as `wall` grows, so the order of the times holds.
 */
function instantOf(timeZone: string, wall: number): number {
  // No zone is a day away from UTC, so these two offsets are the ones on either side of a change near `wall`.
  const before = offsetAt(timeZone, wall - DAY_MS);
  const after = offsetAt(timeZone, wall + DAY_MS);
  if (before === after) return wall - before;
  const shows = [before, after].map((offset) => wall - offset).filter((t) => t + offsetAt(timeZone, t) === wall);
  if (shows.length) return Math.min(...shows);
  // The clock jumped over `wall`: the jump is after `lo` and not after `hi`.
  let lo = wall - after;
  let hi = wall - before;
  while (hi - lo > 1000) {
    const mid = lo + Math.floor((hi - lo) / 2000) * 1000;
    if (offsetAt(timeZone, mid) === before) lo = mid;
    else hi = mid;
  }
  return hi;
}

const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const mod = (a: number, n: number): number => ((a % n) + n) % n;
/** Weeks run from Monday; 1970-01-01 was a Thursday. */
const weekNumber = (day: number): number => Math.floor((day + 3) / 7);

/** Whether the calendar has a run on this day (a day number of its own time zone). */
function runsOn(s: CalendarSchedule, day: number): boolean {
  const n = s.everyN ?? 1;
  const anchor = s.anchorDate ? dayNumber(s.anchorDate)! : 0;
  if (s.every === "day") return mod(day - anchor, n) === 0;
  if (s.every === "week") return s.weekdays!.includes(mod(day + 4, 7)) && mod(weekNumber(day) - weekNumber(anchor), n) === 0;
  const date = new Date(day * DAY_MS);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  return s.monthDays!.some((d) => Math.min(d, last) === date.getUTCDate());
}

function nextCalendarRun(s: CalendarSchedule, after: number): number {
  const minutes = s.times.map(minutesOf).sort((a, b) => a - b);
  // The day on the zone's clock at `after`: once it shows this day, every run of the days before has passed (see instantOf).
  const first = Math.floor((after + offsetAt(s.timeZone, after)) / DAY_MS);
  // The longest step is a year (MAX_EVERY_N), so two hold a run of every schedule the schema lets through.
  for (let day = first; day <= first + 2 * 366; day++) {
    if (!runsOn(s, day)) continue;
    for (const minute of minutes) {
      const at = instantOf(s.timeZone, day * DAY_MS + minute * 60_000);
      if (at > after) return at;
    }
  }
  throw new Error("This schedule never runs");
}

function nextIntervalRun(s: IntervalSchedule, after: Date): number {
  const [hh, mm] = s.atUtc.split(":").map(Number) as [number, number];
  if (s.every === "hour") {
    const d = new Date(after);
    d.setUTCMinutes(mm, 0, 0);
    if (d <= after) d.setUTCHours(d.getUTCHours() + 1);
    return d.getTime();
  }
  const d = new Date(Date.UTC(after.getUTCFullYear(), after.getUTCMonth(), after.getUTCDate(), hh, mm));
  if (s.every === "week") d.setUTCDate(d.getUTCDate() + mod(s.weekday - d.getUTCDay(), 7));
  if (d <= after) d.setUTCDate(d.getUTCDate() + (s.every === "week" ? 7 : 1));
  return d.getTime();
}

/** Whether a schedule runs at given times, not whenever there is money (or enough of it). */
export const hasClock = (schedule: Schedule): boolean => schedule.mode === "interval" || schedule.mode === "calendar";

/** The first run strictly after `after`; null for a schedule without a clock (per deposit, threshold). */
export function nextRunAfter(schedule: Schedule, after: Date): Date | null {
  if (schedule.mode === "interval") return new Date(nextIntervalRun(schedule, after));
  if (schedule.mode === "calendar") return new Date(nextCalendarRun(schedule, after.getTime()));
  return null;
}

/** Whether a run was due after `since` and up to `now`. However many were, they are one: the pot is spent once. */
export function runDueBetween(schedule: Schedule, since: Date, now: Date): boolean {
  const next = nextRunAfter(schedule, since);
  return next !== null && next <= now;
}

/** How many runs ahead a strategy's state names. */
export const NEXT_RUNS_SHOWN = 5;

/** The next `count` runs after `after`; none for a schedule without a clock. */
export function upcomingRuns(schedule: Schedule, after: Date, count = NEXT_RUNS_SHOWN): Date[] {
  const runs: Date[] = [];
  for (let at = nextRunAfter(schedule, after); at !== null && runs.length < count; at = nextRunAfter(schedule, at)) runs.push(at);
  return runs;
}
