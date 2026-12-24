/** Settings › API keys: the form of a key's own limits sends what was changed and nothing else. */
import { NO_KEY_BOUNDS } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { changeOf, draftOf, isExpired, NO_BOUNDS_DRAFT } from "../src/features/settings/key-bounds-model.ts";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const bounds = { strategies: ["a"], dailyBuyUsd: 50, dailySendUsd: 0, expiresAt: "2027-01-31T10:30:00.000Z" };

describe("the form of a key's limits", () => {
  it("empty means no limit, and untouched sends nothing", () => {
    expect(changeOf(NO_BOUNDS_DRAFT)).toEqual({ change: {}, errors: {} });
    // The time set to the minute elsewhere is not rounded to the end of its day.
    expect(changeOf(draftOf(bounds), bounds, NOW)).toEqual({ change: {}, errors: {} });
  });

  it("sends each changed limit; an emptied one is taken off, zero is kept", () => {
    expect(changeOf({ strategies: [], buy: "12,5", send: "", lastDay: "" }, bounds, NOW).change).toEqual({
      strategies: [],
      dailyBuyUsd: 12.5,
      dailySendUsd: null,
      expiresAt: null,
    });
    expect(changeOf({ ...NO_BOUNDS_DRAFT, buy: "0" }).change).toEqual({ dailyBuyUsd: 0 });
  });

  it("works through its last day; a day that is over is refused", () => {
    const until = (lastDay: string) => changeOf({ ...NO_BOUNDS_DRAFT, lastDay }, NO_KEY_BOUNDS, NOW);
    expect(Date.parse(until("2026-12-24").change.expiresAt!)).toBe(new Date("2026-12-24T23:59:59.999").getTime());
    expect(until("2026-12-22")).toEqual({ change: {}, errors: { lastDay: "past" } });
  });

  it.each(["-1", "1000001", "abc"])("%s is not an amount", (text) => {
    expect(changeOf({ ...NO_BOUNDS_DRAFT, buy: text, send: text })).toEqual({ change: {}, errors: { buy: "amount", send: "amount" } });
  });

  it("a key is over at its time, or when the time can't be read", () => {
    expect(isExpired(bounds, NOW)).toBe(false);
    expect(isExpired(bounds, Date.parse(bounds.expiresAt))).toBe(true);
    expect(isExpired({ ...bounds, expiresAt: "?" }, NOW)).toBe(true);
    expect(isExpired(NO_KEY_BOUNDS, NOW)).toBe(false);
  });
});
