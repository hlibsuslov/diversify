import { describe, expect, it } from "vitest";
import { rotationPosition } from "@/features/strategies/rotation";

describe("a monthly rotation that starts on the 31st", () => {
  const anchor = new Date("2026-01-31T00:00:00.000Z");
  const on = (day: string) => {
    const p = rotationPosition(anchor, new Date(`${day}T00:00:00.000Z`), "month", 3);
    return [p.current, p.nextSwitch.toISOString().slice(0, 10)];
  };

  it("names the days the engine switches on (engine/allocator.ts), the 1st after a month without a 31st", () => {
    expect(on("2026-02-15")).toEqual([0, "2026-03-01"]);
    expect(on("2026-03-01")).toEqual([1, "2026-03-31"]);
    expect(on("2026-03-31")).toEqual([2, "2026-05-01"]);
    expect(on("2026-05-01")).toEqual([0, "2026-05-31"]);
  });
});
