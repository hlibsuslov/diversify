/** The figures the strategy cards and the settings window draw: pot progress, activity, even splits, section marks, wallet shares. */
import { describe, expect, it } from "vitest";
import { buildStrategies } from "../src/dev/mock-data.ts";
import { evenWeightBps, potProgress, strategyActivity } from "../src/features/strategies/overview-model.ts";
import { FORM_SECTIONS, sectionMarks, walletShare } from "../src/features/strategies/settings-form-model.ts";
import { draftFromStrategy } from "../src/features/strategies/strategy-draft.ts";
import { scheduleBrief } from "../src/features/strategies/strategy-words.ts";

describe("pot progress", () => {
  it("has no bar without a positive target", () => {
    expect(potProgress(5, null)).toBeNull();
    expect(potProgress(5, 0)).toBeNull();
  });
  it("gives the share and what is missing, capped at 100", () => {
    expect(potProgress(5, 20)).toEqual({ pct: 25, remaining: 15 });
    expect(potProgress(30, 20)).toEqual({ pct: 100, remaining: 0 });
    expect(potProgress(-1, 20)).toEqual({ pct: 0, remaining: 20 });
  });
});

describe("strategy activity", () => {
  const base = { enabled: true, closing: false, potUsd: 0, waitingReason: null };
  it("tells switched on from buying", () => {
    expect(strategyActivity(base)).toBe("active");
    expect(strategyActivity({ ...base, waitingReason: "fee too high" })).toBe("waiting");
    expect(strategyActivity({ ...base, waitingReason: "fee too high", potUsd: 0.15 })).toBe("accumulating");
    expect(strategyActivity({ ...base, enabled: false, waitingReason: "x", potUsd: 3 })).toBe("paused");
    expect(strategyActivity({ ...base, closing: true })).toBe("paused");
  });
});

describe("even split", () => {
  it("reads 20 × 5% as even and a mixed basket as not", () => {
    expect(evenWeightBps(Array(20).fill(500))).toBe(500);
    expect(evenWeightBps([3334, 3333, 3333])).toBe(3333);
    expect(evenWeightBps([5000, 3000, 2000])).toBeNull();
    expect(evenWeightBps([10_000])).toBeNull();
    expect(evenWeightBps([])).toBeNull();
  });
});

describe("section marks", () => {
  const saved = draftFromStrategy(buildStrategies()[0]!);
  it("marks nothing on an untouched form", () => {
    const marks = sectionMarks(saved, saved, {});
    for (const s of FORM_SECTIONS) expect(marks[s], s).toEqual({ changed: false, invalid: false });
  });
  it("marks the groups that hold an edit or an error, both groups for a shared field", () => {
    const marks = sectionMarks({ ...saved, percent: "40", slippagePct: "2" }, saved, { forwardTo: "Choose an address" });
    expect(marks.source.changed).toBe(true);
    expect(marks.fee.changed).toBe(true);
    expect(marks.advanced.changed).toBe(true);
    expect(marks.destination).toEqual({ changed: false, invalid: true });
    expect(marks.name.changed).toBe(false);
  });
});

describe("wallet share", () => {
  it("splits a wallet into this strategy, the others and what is left", () => {
    expect(walletShare(25, 50)).toEqual({ mine: 25, others: 50, free: 25, over: 0 });
    expect(walletShare(Number.NaN, 30)).toEqual({ mine: 0, others: 30, free: 70, over: 0 });
    expect(walletShare(60, 70)).toEqual({ mine: 60, others: 70, free: 0, over: 30 });
  });
});

describe("schedule in a few words", () => {
  it("names each schedule", () => {
    expect(scheduleBrief({ mode: "per_deposit" })).toBe("Each deposit");
    expect(scheduleBrief({ mode: "threshold", minBatchUsd: 25 })).toBe("At $25");
    expect(scheduleBrief({ mode: "interval", every: "day", atUtc: "03:00", weekday: 1 })).toBe("Daily 03:00 UTC");
    expect(scheduleBrief({ mode: "interval", every: "week", atUtc: "12:00", weekday: 1 })).toBe("Mon 12:00 UTC");
  });
});
