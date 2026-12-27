import { afterEach, describe, expect, it, vi } from "vitest";
import { formatDayOfYear, formatDays } from "../src/lib/format.ts";

afterEach(() => vi.unstubAllEnvs());

describe("a day the server counted", () => {
  it.each(["America/Los_Angeles", "UTC", "Pacific/Auckland"])("is the same day for a viewer in %s", (zone) => {
    vi.stubEnv("TZ", zone);
    expect(formatDays("2026-12-13")).toBe("13 Dec");
    expect(formatDayOfYear("2026-12-13")).toBe("13 Dec 2026");
  });
});
