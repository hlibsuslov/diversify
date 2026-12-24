/** A schedule on several days or times, in the strategy form: what it saves, reads back, says and refuses. */
import { afterAll, describe, expect, it } from "vitest";
import { nextRunAfter, Schedule, StrategyInput } from "@diversify/shared";
import { buildStrategies } from "../src/dev/mock-data.ts";
import { anotherTime, calendarErrors, emptyCalendar, toCalendar, type CalendarDraft } from "../src/features/strategies/calendar-draft.ts";
import { copyStrategyDraft } from "../src/features/strategies/duplicate.ts";
import { nextRunLine, previewRun } from "../src/features/strategies/run-time.ts";
import { detectTiming } from "../src/features/strategies/speed-presets.ts";
import { sanitizeStrategyDraft, strategyBase } from "../src/features/strategies/strategy-draft-store.ts";
import { buildInput, draftFromStrategy, emptyDraft, scheduleOf } from "../src/features/strategies/strategy-draft.ts";
import { scheduleBrief, scheduleWords } from "../src/features/strategies/strategy-words.ts";
import { zoneNames } from "../src/features/strategies/time-zones.ts";
import { setLocale } from "../src/lib/i18n/index.ts";

const saved = buildStrategies()[0]!;
const kyiv: Schedule = {
  mode: "calendar",
  every: "week",
  weekdays: [4, 1],
  times: ["09:00", "18:30"],
  timeZone: "Europe/Kyiv",
  everyN: 2,
  anchorDate: "2026-12-21",
};
const month: Schedule = { mode: "calendar", every: "month", monthDays: [1, 15, 31], times: ["12:00"], timeZone: "UTC" };
const everyThird: Schedule = { mode: "calendar", every: "day", times: ["12:00"], timeZone: "America/New_York", everyN: 3, anchorDate: "2026-12-21" };

afterAll(() => setLocale("en"));

describe("a saved calendar in the form", () => {
  it.each([kyiv, month, everyThird])("is saved again as it was: $every", (schedule) => {
    const { input, errors } = buildInput(draftFromStrategy({ ...saved, schedule }));
    expect(errors).toEqual({});
    expect(StrategyInput.parse(input).schedule).toEqual(schedule);
  });

  it("survives a stored draft and a copy, and none of the When to buy choices claims it", () => {
    const draft = draftFromStrategy({ ...saved, schedule: kyiv });
    expect(scheduleOf(sanitizeStrategyDraft(JSON.parse(JSON.stringify(draft)))!)).toEqual(kyiv);
    expect(scheduleOf(copyStrategyDraft({ ...saved, schedule: kyiv }, "Copy"))).toEqual(kyiv);
    expect(detectTiming(draft)).toBe("custom");
  });

  it("keeps the fingerprint of strategies without one, so their drafts stay good", () => {
    expect(strategyBase(saved)).not.toContain("calTimes");
    expect(strategyBase({ ...saved, schedule: kyiv })).not.toBe(strategyBase({ ...saved, schedule: { ...kyiv, timeZone: "UTC" } }));
  });
});

describe("from the simple form", () => {
  it.each(["day", "week"] as const)("opening the longer form changes no run: every %s", (every) => {
    const simple = { ...emptyDraft(), scheduleMode: "interval" as const, every, atUtc: "08:15", weekday: "3" };
    const longer = { ...simple, ...toCalendar(simple) };
    for (let at = Date.UTC(2026, 0, 1), i = 0; i < 400; i++, at += 7 * 3_600_000)
      expect(nextRunAfter(scheduleOf(longer), new Date(at))).toEqual(nextRunAfter(scheduleOf(simple), new Date(at)));
    // And back: the simple form still holds what it held.
    expect(scheduleOf({ ...longer, scheduleMode: "interval" })).toEqual(scheduleOf(simple));
  });

  it("offers a free time", () => {
    expect(anotherTime(["09:00", "18:30"])).toBe("19:00");
    expect(anotherTime(["23:00"])).toBe("00:00");
    expect(anotherTime(["23:00", "00:00"])).toBe("01:00");
    expect(anotherTime([""])).toBe("01:00");
  });
});

describe("what the form refuses", () => {
  const errorsOf = (d: Partial<CalendarDraft>) => Object.keys(calendarErrors({ ...emptyCalendar(), ...d }));
  it.each<[Partial<CalendarDraft>, string[]]>([
    [{}, []],
    [{ calTimes: [""] }, ["calTimes"]],
    [{ calTimes: [] }, ["calTimes"]],
    [{ calTimes: ["09:00", "09:00"] }, ["calTimes"]],
    [{ calTimes: Array.from({ length: 25 }, (_, i) => `09:${String(i + 10)}`) }, ["calTimes"]],
    [{ calEvery: "week", calWeekdays: [] }, ["calWeekdays"]],
    [{ calEvery: "month", calMonthDays: [] }, ["calMonthDays"]],
    [{ calEveryN: "", calAnchor: "2026-12-21" }, ["calEveryN"]],
    [{ calEveryN: "366", calAnchor: "2026-12-21" }, ["calEveryN"]],
    [{ calEvery: "week", calEveryN: "53", calAnchor: "2026-12-21" }, ["calEveryN"]],
    [{ calEveryN: "2", calAnchor: "" }, ["calAnchor"]],
    [{ calZone: "Mars/Base" }, ["calZone"]],
    // A choice the unit doesn't use is no error.
    [{ calWeekdays: [], calMonthDays: [] }, []],
    [{ calEvery: "month", calEveryN: "" }, []],
  ])("%j: %j", (d, fields) => expect(errorsOf(d)).toEqual(fields));
});

describe("a calendar in words", () => {
  const many: Schedule = { mode: "calendar", every: "day", times: ["18:00", "06:00", "12:00", "00:00"], timeZone: "UTC" };
  it("in English", () => {
    setLocale("en");
    expect(scheduleWords(kyiv)).toBe("Mon, Thu every 2 weeks · 09:00, 18:30 Kyiv");
    expect(scheduleWords(month)).toBe("Monthly: 1, 15, last day · 12:00 UTC");
    expect(scheduleWords(everyThird)).toBe("Every 3 days · 12:00 New York");
    expect(scheduleWords(many)).toBe("Every day · 00:00, 06:00, 12:00, 18:00 UTC");
    expect(scheduleBrief(many)).toBe("Every day · 4 times");
  });
  it("in Ukrainian", () => {
    setLocale("uk");
    expect(scheduleWords(everyThird)).toBe("Кожні 3 дні · 12:00 New York");
    expect(scheduleWords({ ...everyThird, everyN: 5 })).toBe("Кожні 5 днів · 12:00 New York");
    expect(scheduleWords({ ...everyThird, everyN: 21 })).toBe("Кожен 21 день · 12:00 New York");
  });
});

describe("time zones", () => {
  it("are offered by today's names, each once, the first ones leading", () => {
    const names = zoneNames(["America/New_York", "UTC"]);
    expect(names.slice(0, 2)).toEqual(["America/New_York", "UTC"]);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("Europe/Kyiv");
    expect(names).not.toContain("Europe/Kiev");
    expect(names).toContain("Asia/Kolkata");
  });
  it("offers only names the schedule takes", () => {
    for (const timeZone of zoneNames([])) expect(Schedule.safeParse({ ...kyiv, timeZone }).success, timeZone).toBe(true);
  });
});

describe("the next run", () => {
  const now = new Date("2026-12-24T12:00:00Z");
  it("is shown by the viewer's clock, and by the schedule's when it differs", () => {
    setLocale("en");
    // The week of 2026-12-21: Thursday 18:30 in Kyiv is 16:30 UTC.
    expect(previewRun(kyiv, now, null, "UTC")).toEqual({ when: "Thu, Dec 24, 16:30", zone: "Thu 18:30 Kyiv", due: false });
    expect(previewRun(kyiv, now, null, "Europe/Kyiv")).toMatchObject({ when: "Thu, Dec 24, 18:30", zone: null });
    // The day differs too.
    expect(previewRun({ ...month, monthDays: [1] }, now, null, "Pacific/Auckland")).toMatchObject({ when: "Sat, Jan 2, 01:00", zone: "Fri 12:00 UTC" });
  });
  it("says when a time has passed since the last buy", () => {
    expect(previewRun(kyiv, now, "2026-12-24T06:59:00Z", "UTC")?.due).toBe(true);
    expect(previewRun(kyiv, now, "2026-12-24T07:00:00Z", "UTC")?.due).toBe(false);
  });
  it("names a far date once", () => {
    setLocale("en");
    const at = (iso: string) => nextRunLine(iso, { ...month, times: ["12:00"] } as Schedule, now.getTime());
    expect(at("2026-12-25T12:00:00Z")).toMatch(/^in 24h · 25 Dec/);
    expect(at("2027-01-15T12:00:00Z")).toMatch(/^15 Jan[^·]*$/);
  });
  it("is silent without a clock or with a schedule that isn't whole", () => {
    expect(previewRun({ mode: "per_deposit" }, now, null)).toBeNull();
    expect(previewRun({ ...kyiv, times: [""] } as Schedule, now, null)).toBeNull();
  });
});
