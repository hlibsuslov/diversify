/** The figures the strategy cards and the settings window draw: pot progress, activity, even splits, section marks, wallet shares. */
import { describe, expect, it } from "vitest";
import { buildStrategies } from "../src/dev/mock-data.ts";
import { evenWeightBps, potProgress, strategyActivity } from "../src/features/strategies/overview-model.ts";
import { FORM_SECTIONS, sectionMarks, walletShare } from "../src/features/strategies/settings-form-model.ts";
import { customizedKeys, detailKeys } from "../src/features/strategies/details-model.ts";
import { feePatch, timingPatch } from "../src/features/strategies/speed-presets.ts";
import { draftFromStrategy, newStrategyDraft } from "../src/features/strategies/strategy-draft.ts";
import { summaryValues } from "../src/features/strategies/strategy-summary.ts";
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

describe("the configurator's details and summary rail", () => {
  const ctx = { chain: "ethereum" as const, wallet: undefined, baskets: [], book: [], customized: 0 };

  it("a new draft sends purchases on, with nothing picked", () => {
    const d = newStrategyDraft();
    expect(d.destMode).toBe("forward");
    expect(d.forwardTo).toBe("");
    expect(d.delivery).toBe("direct_or_forward");
    expect(summaryValues(d, ctx).destination).toEqual({ text: "Choose an address", missing: true });
  });

  it("names a picked address from the book, a kept one by its short form, and keeping in the wallet", () => {
    const book = [{ id: "a", chain: "ethereum" as const, address: "0xAbC0000000000000000000000000000000000001", label: "Cold", createdAt: "" }];
    const to = { ...newStrategyDraft(), forwardTo: "0xabc0000000000000000000000000000000000001" };
    expect(summaryValues(to, { ...ctx, book }).destination.text).toBe("Cold");
    expect(summaryValues({ ...to, forwardTo: "0x1111111111111111111111111111111111111111" }, ctx).destination.text).toBe("0x1111…1111");
    expect(summaryValues({ ...to, destMode: "hold" }, ctx).destination.text).toBe("Keep in wallet");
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

  it("reads When to buy stocks back in the rail and marks it, not Advanced, when its choice or premium is edited or wrong", () => {
    const base = newStrategyDraft();
    expect(summaryValues(base, ctx).stocks.text).toBe("Any time, at once · ≤2% premium");
    expect(summaryValues({ ...base, pricingPolicy: "STRICT_MARKET_HOURS", stockPremium: "" }, ctx).stocks.text).toBe("US hours");
    expect(summaryValues({ ...base, stockLastClosePremium: "5" }, ctx).stocks.text).toBe("Any time, at once · ≤2% premium · ≤5% over last close");
    const edited = sectionMarks({ ...base, pricingPolicy: "EXTENDED_HOURS", stockPremium: "3" }, base, {});
    expect(edited.stocks).toEqual({ changed: true, invalid: false });
    expect(edited.advanced.changed).toBe(false);
    expect(sectionMarks(base, base, { stockPremium: "Set a highest premium" }).stocks.invalid).toBe(true);
    expect(sectionMarks(base, base, { stockLastClosePremium: "Use between 0.1% and 50%" }).advanced.invalid).toBe(false);
  });
});
