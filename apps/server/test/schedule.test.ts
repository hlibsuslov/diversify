import { type CalendarSchedule, nextRunAfter, runDueBetween, Schedule, ScheduleInput, upcomingRuns } from "@diversify/shared";
import { describe, expect, it } from "vitest";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const at = (iso: string) => new Date(iso);
const calendar = (s: object) => Schedule.parse({ mode: "calendar", ...s }) as CalendarSchedule;
const isoRuns = (s: Schedule, after: string, count: number) => upcomingRuns(s, at(after), count).map((d) => d.toISOString().replace(":00.000Z", "Z"));

/** A clock written apart from the one under test: what the zone's wall shows at an instant. */
const wallOf = (timeZone: string, d: Date): { date: string; time: string; weekday: string } => {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, dateStyle: "short", timeStyle: "short" }).format(d).split(", ");
  const [dd, mm, yyyy] = parts[0]!.split("/");
  return {
    date: `${yyyy}-${mm}-${dd}`,
    time: parts[1]!,
    weekday: new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(d),
  };
};

/** A small seeded generator: the same cases on every run. */
function random(seed: number) {
  let x = seed;
  const next = () => {
    x = (Math.imul(x, 1_103_515_245) + 12_345) & 0x7fffffff;
    return x / 0x80000000;
  };
  return {
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    of: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!,
  };
}

describe("interval: the first form, as it always ran", () => {
  it("fires daily at the given UTC time", () => {
    const s = { mode: "interval" as const, every: "day" as const, atUtc: "12:00", weekday: 1 };
    expect(nextRunAfter(s, at("2026-12-09T13:00:00Z"))?.toISOString()).toBe("2026-12-10T12:00:00.000Z");
    expect(runDueBetween(s, at("2026-12-09T11:00:00Z"), at("2026-12-09T12:00:01Z"))).toBe(true);
    expect(runDueBetween(s, at("2026-12-09T12:00:01Z"), at("2026-12-09T20:00:00Z"))).toBe(false);
  });
  it("fires weekly on the weekday", () => {
    const s = { mode: "interval" as const, every: "week" as const, atUtc: "09:30", weekday: 1 };
    expect(nextRunAfter(s, at("2026-12-09T00:00:00Z"))?.toISOString()).toBe("2026-12-14T09:30:00.000Z"); // Monday
  });
  it("fires hourly at the given minute", () => {
    const s = { mode: "interval" as const, every: "hour" as const, atUtc: "00:15", weekday: 1 };
    expect(nextRunAfter(s, at("2026-12-09T10:20:00Z"))?.toISOString()).toBe("2026-12-09T11:15:00.000Z");
  });
  it("runs at exactly the instants of the same days and times written as a calendar in UTC", () => {
    const from = Date.UTC(2023, 11, 30);
    for (const time of ["00:00", "03:00", "12:00", "23:59"]) {
      for (let weekday = -1; weekday < 7; weekday++) {
        const old = Schedule.parse({ mode: "interval", every: weekday < 0 ? "day" : "week", atUtc: time, ...(weekday < 0 ? {} : { weekday }) });
        const now = calendar({ every: weekday < 0 ? "day" : "week", times: [time], ...(weekday < 0 ? {} : { weekdays: [weekday] }) });
        for (let t = from; t < from + 500 * DAY; t += 17 * HOUR + 1_234_567) {
          const run = nextRunAfter(old, new Date(t))!;
          expect(nextRunAfter(now, new Date(t))).toEqual(run);
          expect(nextRunAfter(now, run)).toEqual(nextRunAfter(old, run));
        }
      }
    }
  });
});

describe("a schedule without a clock", () => {
  it("has no next run and is never due", () => {
    for (const s of [Schedule.parse({ mode: "per_deposit" }), Schedule.parse({ mode: "threshold", minBatchUsd: 25 })]) {
      expect(nextRunAfter(s, at("2026-12-09T00:00:00Z"))).toBeNull();
      expect(upcomingRuns(s, at("2026-12-09T00:00:00Z"))).toEqual([]);
      expect(runDueBetween(s, at("2020-01-01T00:00:00Z"), at("2026-12-09T00:00:00Z"))).toBe(false);
    }
  });
});

describe("what a schedule may say", () => {
  const refused = (s: object) => {
    const parsed = ScheduleInput.safeParse(s);
    return parsed.success ? null : parsed.error.issues.map((i) => i.path.join("."));
  };

  it.each([Schedule, ScheduleInput])("reads every older schedule back in the form it was written", (Schedule) => {
    for (const s of [
      { mode: "per_deposit" },
      { mode: "threshold", minBatchUsd: 20 },
      { mode: "interval", every: "hour", atUtc: "00:15", weekday: 1 },
      { mode: "interval", every: "day", atUtc: "03:00", weekday: 1 },
      { mode: "interval", every: "week", atUtc: "09:30", weekday: 0 },
    ])
      expect(Schedule.parse(s)).toEqual(s);
    expect(Schedule.parse({ mode: "interval", every: "week" })).toEqual({ mode: "interval", every: "week", atUtc: "12:00", weekday: 1 });
    // Fields it never knew are dropped, as before.
    expect(Schedule.parse({ mode: "interval", every: "day", note: "x" })).toEqual({ mode: "interval", every: "day", atUtc: "12:00", weekday: 1 });
  });

  it("reads a calendar back as written, in UTC when no zone is named", () => {
    const s = { mode: "calendar", every: "week", times: ["18:00", "09:00"], timeZone: "Europe/Kyiv", weekdays: [4, 1], everyN: 2, anchorDate: "2027-01-04" };
    expect(Schedule.parse(s)).toEqual(s);
    expect(calendar({ every: "day", times: ["09:00"] })).toEqual({ mode: "calendar", every: "day", times: ["09:00"], timeZone: "UTC" });
  });

  it("refuses a calendar's fields in an interval instead of dropping them", () => {
    expect(refused({ mode: "interval", every: "week", weekdays: [1, 4] })).toEqual(["weekdays"]);
    expect(refused({ mode: "interval", every: "day", times: ["09:00"], timeZone: "Europe/Kyiv" })).toEqual(["times", "timeZone"]);
  });

  it("refuses what would never run, or not as it reads", () => {
    const day = { mode: "calendar", every: "day", times: ["09:00"] };
    const week = { ...day, every: "week", weekdays: [1] };
    const month = { ...day, every: "month", monthDays: [1] };
    expect([refused(day), refused(week), refused(month)]).toEqual([null, null, null]);
    expect(refused({ ...day, times: [] })).toEqual(["times"]);
    expect(refused({ mode: "calendar", every: "day" })).toEqual(["times"]);
    for (const time of ["24:00", "9:00", "12:60", "noon"]) expect(refused({ ...day, times: [time] }), time).toEqual(["times.0"]);
    expect(refused({ ...day, times: ["09:00", "09:00"] })).toEqual(["times"]);
    expect(refused({ ...day, atUtc: "10:00" })).not.toBeNull();
    expect(refused({ ...week, weekdays: [] })).toEqual(["weekdays"]);
    expect(refused({ ...week, weekdays: undefined })).toEqual(["weekdays"]);
    expect(refused({ ...week, weekdays: [7] })).toEqual(["weekdays.0"]);
    expect(refused({ ...week, weekdays: [1, 1] })).toEqual(["weekdays"]);
    expect(refused({ ...day, weekdays: [1] })).toEqual(["weekdays"]);
    expect(refused({ ...month, monthDays: undefined })).toEqual(["monthDays"]);
    expect(refused({ ...month, monthDays: [0] })).toEqual(["monthDays.0"]);
    expect(refused({ ...month, monthDays: [32] })).toEqual(["monthDays.0"]);
    expect(refused({ ...week, monthDays: [1] })).toEqual(["monthDays"]);
    expect(refused({ ...day, everyN: 0 })).toEqual(["everyN"]);
    expect(refused({ ...day, everyN: 366, anchorDate: "2027-01-01" })).toEqual(["everyN"]);
    expect(refused({ ...week, everyN: 53, anchorDate: "2027-01-01" })).toEqual(["everyN"]);
    expect(refused({ ...month, everyN: 2, anchorDate: "2027-01-01" })).toEqual(["everyN"]);
    expect(refused({ ...day, everyN: 2 })).toEqual(["anchorDate"]);
    expect(refused({ ...day, anchorDate: "2027-01-01" })).toEqual(["anchorDate"]);
    for (const date of ["2027-02-29", "2027-13-01", "2027-1-1", "1999-01-01"])
      expect(refused({ ...day, everyN: 2, anchorDate: date }), date).toContain("anchorDate");
  });

  it("takes IANA zones only: an offset has no daylight saving", () => {
    for (const timeZone of ["UTC", "Europe/Kyiv", "America/Argentina/Buenos_Aires", "Asia/Kathmandu", "Etc/GMT+3"])
      expect(refused({ mode: "calendar", every: "day", times: ["09:00"], timeZone }), timeZone).toBeNull();
    for (const timeZone of ["", "+03:00", "Europe/Atlantis", "Kyiv time", "UTC; DROP"])
      expect(refused({ mode: "calendar", every: "day", times: ["09:00"], timeZone }), timeZone).toEqual(["timeZone"]);
  });
});

describe("calendar", () => {
  it("runs on several weekdays at several times, in order whatever order they were written in", () => {
    const s = calendar({ every: "week", weekdays: [4, 1], times: ["18:00", "09:00"] });
    expect(isoRuns(s, "2027-01-04T09:00:00Z", 4)).toEqual(["2027-01-04T18:00Z", "2027-01-07T09:00Z", "2027-01-07T18:00Z", "2027-01-11T09:00Z"]);
  });

  it("runs every N days from the anchor, which is a day it runs on, and counts back from it too", () => {
    const s = calendar({ every: "day", everyN: 10, anchorDate: "2027-03-01", times: ["12:00"] });
    expect(isoRuns(s, "2027-01-30T00:00:00Z", 4)).toEqual(["2027-01-30T12:00Z", "2027-02-09T12:00Z", "2027-02-19T12:00Z", "2027-03-01T12:00Z"]);
  });

  it("runs every N weeks from the anchor's week, Monday to Sunday, whichever day of it the anchor is", () => {
    for (const anchorDate of ["2027-01-04", "2027-01-07", "2027-01-10"]) {
      const s = calendar({ every: "week", everyN: 2, anchorDate, weekdays: [0, 1], times: ["12:00"] });
      // Monday the 4th and Sunday the 10th are one week.
      expect(isoRuns(s, "2026-12-20T13:00:00Z", 5), anchorDate).toEqual([
        "2026-12-21T12:00Z",
        "2026-12-27T12:00Z",
        "2027-01-04T12:00Z",
        "2027-01-10T12:00Z",
        "2027-01-18T12:00Z",
      ]);
    }
  });

  it("the 31st is the last day of a shorter month, and days that fall on it together are one run", () => {
    const last = calendar({ every: "month", monthDays: [31], times: ["12:00"] });
    expect(isoRuns(last, "2027-01-01T00:00:00Z", 5)).toEqual([
      "2027-01-31T12:00Z",
      "2027-02-28T12:00Z",
      "2027-03-31T12:00Z",
      "2027-04-30T12:00Z",
      "2027-05-31T12:00Z",
    ]);
    const three = calendar({ every: "month", monthDays: [29, 30, 31], times: ["12:00"] });
    expect(isoRuns(three, "2028-01-31T12:00:00Z", 2)).toEqual(["2028-02-29T12:00Z", "2028-03-29T12:00Z"]); // a leap year
    expect(isoRuns(three, "2027-01-31T12:00:00Z", 2)).toEqual(["2027-02-28T12:00Z", "2027-03-29T12:00Z"]);
    expect(isoRuns(calendar({ every: "month", monthDays: [15, 1], times: ["12:00"] }), "2027-01-01T12:00:00Z", 3)).toEqual([
      "2027-01-15T12:00Z",
      "2027-02-01T12:00Z",
      "2027-02-15T12:00Z",
    ]);
  });

  it("keeps the wall clock's time through both changes of the clock", () => {
    const s = calendar({ every: "day", times: ["09:00"], timeZone: "Europe/Kyiv" });
    // 28 March 2027: 03:00 becomes 04:00. 31 October 2027: 04:00 becomes 03:00.
    expect(isoRuns(s, "2027-03-27T00:00:00Z", 2)).toEqual(["2027-03-27T07:00Z", "2027-03-28T06:00Z"]);
    expect(isoRuns(s, "2027-10-30T00:00:00Z", 2)).toEqual(["2027-10-30T06:00Z", "2027-10-31T07:00Z"]);
  });

  it("a time the clock jumps over runs at the jump, once", () => {
    const s = calendar({ every: "day", times: ["03:30"], timeZone: "Europe/Kyiv" });
    expect(isoRuns(s, "2027-03-27T00:00:00Z", 3)).toEqual(["2027-03-27T01:30Z", "2027-03-28T01:00Z", "2027-03-29T00:30Z"]);
    // Every time inside the jump is that one moment, and so is the time the clock jumps to.
    const many = calendar({ every: "day", times: ["03:00", "03:30", "04:00", "05:00"], timeZone: "Europe/Kyiv" });
    expect(isoRuns(many, "2027-03-28T00:30:00Z", 2)).toEqual(["2027-03-28T01:00Z", "2027-03-28T02:00Z"]);
  });

  it("a time that happens twice runs the first time only", () => {
    const s = calendar({ every: "day", times: ["03:30"], timeZone: "Europe/Kyiv" });
    expect(isoRuns(s, "2027-10-31T00:00:00Z", 2)).toEqual(["2027-10-31T00:30Z", "2027-11-01T01:30Z"]);
    // Asked between the two: the second is not a run of its own.
    expect(isoRuns(s, "2027-10-31T00:31:00Z", 1)).toEqual(["2027-11-01T01:30Z"]);
  });

  it("knows zones of odd offsets, a half-hour change, a change at midnight and a skipped day", () => {
    expect(isoRuns(calendar({ every: "day", times: ["09:00"], timeZone: "Asia/Kathmandu" }), "2027-01-01T00:00:00Z", 1)).toEqual(["2027-01-01T03:15Z"]);
    expect(isoRuns(calendar({ every: "day", times: ["09:00"], timeZone: "Pacific/Chatham" }), "2027-01-01T00:00:00Z", 1)).toEqual(["2027-01-01T19:15Z"]);
    expect(isoRuns(calendar({ every: "day", times: ["00:00"], timeZone: "Pacific/Kiritimati" }), "2027-01-01T00:00:00Z", 1)).toEqual(["2027-01-01T10:00Z"]);
    // Lord Howe moves by half an hour: 02:00 becomes 02:30 on 4 October 2026.
    expect(isoRuns(calendar({ every: "day", times: ["02:15"], timeZone: "Australia/Lord_Howe" }), "2026-10-02T16:00:00Z", 2)).toEqual([
      "2026-10-03T15:30Z",
      "2026-10-04T15:15Z",
    ]);
    // Havana jumps from 00:00 to 01:00 on 8 March 2026: midnight of that day is the jump.
    expect(isoRuns(calendar({ every: "day", times: ["00:00"], timeZone: "America/Havana" }), "2026-03-07T12:00:00Z", 2)).toEqual([
      "2026-03-08T05:00Z",
      "2026-03-09T04:00Z",
    ]);
    // Samoa had no 30 December 2011: its run is the moment the day was skipped.
    expect(isoRuns(calendar({ every: "day", times: ["12:00"], timeZone: "Pacific/Apia" }), "2011-12-29T00:00:00Z", 3)).toEqual([
      "2011-12-29T22:00Z",
      "2011-12-30T10:00Z",
      "2011-12-30T22:00Z",
    ]);
  });
});

const ZONES = [
  "UTC",
  "Europe/Kyiv",
  "America/New_York",
  "America/St_Johns",
  "America/Havana",
  "America/Santiago",
  "Africa/Casablanca",
  "Asia/Kathmandu",
  "Asia/Gaza",
  "Australia/Lord_Howe",
  "Pacific/Chatham",
  "Pacific/Kiritimati",
];

function randomCalendar(r: ReturnType<typeof random>): CalendarSchedule {
  const some = (n: number, make: () => number) => [...new Set(Array.from({ length: n }, make))];
  const every = r.of(["day", "week", "month"] as const);
  const everyN = every === "month" ? 1 : r.of([1, 1, 2, 3, every === "day" ? 365 : 52]);
  const times = some(r.int(1, 5), () => r.int(0, 47) * 30).map((m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
  return calendar({
    every,
    times,
    timeZone: r.of(ZONES),
    ...(every === "week" ? { weekdays: some(r.int(1, 7), () => r.int(0, 6)) } : {}),
    ...(every === "month" ? { monthDays: some(r.int(1, 4), () => r.int(1, 31)) } : {}),
    ...(everyN > 1 ? { everyN, anchorDate: `2027-${String(r.int(1, 12)).padStart(2, "0")}-${String(r.int(1, 28)).padStart(2, "0")}` } : {}),
  });
}

/** The days a calendar runs on, worked out from the words of ADR 0021 and not from the code: by date text. */
function shouldRunOn(s: CalendarSchedule, date: string): boolean {
  const day = Date.parse(`${date}T00:00:00Z`) / DAY;
  const anchor = s.anchorDate ? Date.parse(`${s.anchorDate}T00:00:00Z`) / DAY : day;
  const monday = (d: number) => d - ((new Date(d * DAY).getUTCDay() + 6) % 7);
  if (s.every === "day") return Math.abs(day - anchor) % (s.everyN ?? 1) === 0;
  if (s.every === "week") return s.weekdays!.includes(new Date(day * DAY).getUTCDay()) && Math.abs(monday(day) - monday(anchor)) % (7 * (s.everyN ?? 1)) === 0;
  const isLast = new Date((day + 1) * DAY).getUTCDate() === 1;
  const n = Number(date.slice(8));
  return s.monthDays!.includes(n) || (isLast && s.monthDays!.some((d) => d > n));
}

describe("any calendar, over more than a year", () => {
  const cases = Array.from({ length: 60 }, (_, i) => randomCalendar(random(i * 7919 + 1)));
  const from = at("2026-12-24T07:11:13Z");
  const to = new Date(from.getTime() + 400 * DAY);
  const runsOf = (s: Schedule) => {
    const runs: Date[] = [];
    for (let t = nextRunAfter(s, from)!; t <= to; t = nextRunAfter(s, t)!) runs.push(t);
    return runs;
  };

  it("only goes forward, whole minutes, and asking from anywhere between two runs gives the later one", () => {
    const r = random(5);
    for (const s of cases) {
      const runs = runsOf(s);
      const label = JSON.stringify(s);
      let before = from;
      for (const run of runs) {
        expect(run.getTime()).toBeGreaterThan(before.getTime());
        expect(run.getTime() % 60_000).toBe(0);
        const between = new Date(r.int(before.getTime(), run.getTime() - 1));
        expect(nextRunAfter(s, between), label).toEqual(run);
        expect(runDueBetween(s, between, new Date(run.getTime() - 1))).toBe(false);
        expect(runDueBetween(s, between, run)).toBe(true);
        before = run;
      }
    }
  });

  it("runs every day it says at every time it says, once, and on no other day", () => {
    for (const s of cases) {
      const seen = new Map<string, string[]>();
      for (const run of runsOf(s)) {
        const wall = wallOf(s.timeZone, run);
        seen.set(wall.date, [...(seen.get(wall.date) ?? []), wall.time]);
      }
      // The first and the last day are cut by the range.
      for (let t = from.getTime() + 2 * DAY; t < to.getTime() - 2 * DAY; t += DAY) {
        const date = new Date(t).toISOString().slice(0, 10);
        const times = seen.get(date) ?? [];
        const label = `${date} ${JSON.stringify(s)}`;
        if (!shouldRunOn(s, date)) {
          expect(times, label).toEqual([]);
          continue;
        }
        const wanted = [...s.times].sort();
        const kept = wanted.filter((w) => times.includes(w));
        // Two instants show one time only when the clock goes back, and then the first is the run.
        expect(new Set(times).size, label).toBe(times.length);
        // A time that is missing was jumped over: one run stands for all such times, at the jump, and it is not a time of the list.
        const jumped = times.filter((x) => !wanted.includes(x));
        if (kept.length === wanted.length) expect(jumped, label).toEqual([]);
        else expect(jumped.length <= 1 && times.length >= 1, label).toBe(true);
      }
    }
  });
});
