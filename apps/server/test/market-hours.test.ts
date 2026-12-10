import { describe, expect, it } from "vitest";
import { isUsMarketOpen, nextUsMarketOpen } from "../src/engine/market-hours.ts";

describe("US market hours", () => {
  it("is open on a regular weekday session (EST and EDT)", () => {
    expect(isUsMarketOpen(new Date("2026-12-09T15:00:00Z"))).toBe(true); // 10:00 EST
    expect(isUsMarketOpen(new Date("2026-12-09T14:29:00Z"))).toBe(false); // 09:29 EST
    expect(isUsMarketOpen(new Date("2026-12-09T21:00:00Z"))).toBe(false); // 16:00 EST
    expect(isUsMarketOpen(new Date("2026-07-14T13:30:00Z"))).toBe(true); // 09:30 EDT
  });
  it("is closed on weekends, holidays and after early closes", () => {
    expect(isUsMarketOpen(new Date("2026-12-12T16:00:00Z"))).toBe(false); // Saturday
    expect(isUsMarketOpen(new Date("2026-12-25T16:00:00Z"))).toBe(false); // Christmas
    expect(isUsMarketOpen(new Date("2026-12-24T17:30:00Z"))).toBe(true); // 12:30 EST
    expect(isUsMarketOpen(new Date("2026-12-24T18:30:00Z"))).toBe(false); // 13:30 EST, early close
  });
  it("finds the next open", () => {
    expect(nextUsMarketOpen(new Date("2026-12-11T22:00:00Z")).toISOString()).toBe("2026-12-14T14:30:00.000Z"); // Fri evening → Mon 09:30 EST
  });
});
