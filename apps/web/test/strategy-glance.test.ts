/** The figures the strategy cards and the settings window draw: pot progress, activity, even splits, wallet shares. */
import { describe, expect, it } from "vitest";
import { evenWeightBps, potProgress, strategyActivity } from "../src/features/strategies/overview-model.ts";
import { walletShare } from "../src/features/strategies/settings-form-model.ts";
import { customizedKeys, detailKeys } from "../src/features/strategies/details-model.ts";
import { feePatch, timingPatch } from "../src/features/strategies/speed-presets.ts";
import { newStrategyDraft } from "../src/features/strategies/strategy-draft.ts";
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

describe("the configurator's details", () => {
  it("a new draft sends purchases on, with nothing picked", () => {
    const d = newStrategyDraft();
    expect(d.destMode).toBe("forward");
    expect(d.forwardTo).toBe("");
    expect(d.delivery).toBe("direct_or_forward");
  });

  it("shows the delivery row only for an address; stocks are a decision of their own, not a row", () => {
    expect(detailKeys(newStrategyDraft())).toContain("delivery");
    expect(detailKeys({ ...newStrategyDraft(), destMode: "hold" })).not.toContain("delivery");
    expect(detailKeys(newStrategyDraft())).not.toContain("stocks");
  });

  it("counts tuned rows, not the choices: a fee level or a timing preset is not tuning", () => {
    expect(customizedKeys(newStrategyDraft())).toEqual([]);
    expect(customizedKeys({ ...newStrategyDraft(), ...feePatch("fast"), ...timingPatch("daily") })).toEqual([]);
    expect(customizedKeys({ ...newStrategyDraft(), maxFeePct: "4", dex: "uniswap-v3" })).toEqual(["costs", "venue"]);
  });
});
