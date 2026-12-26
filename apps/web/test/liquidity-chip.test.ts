/** What a liquidity chip says for each state of a profile, and the ladder its popover tabulates. */
import { beforeEach, describe, expect, it } from "vitest";
import type { LiquidityGrade } from "@diversify/shared";
import { badgeText, chipLabel, chipModel, chipText, depthText, ladderRows, lookupChipModel } from "../src/components/common/liquidity-chip-model.ts";
import type { LiquidityView } from "../src/hooks/use-liquidity.ts";
import { setLocale, TRANSLATORS } from "../src/lib/i18n/core.ts";

const t = TRANSLATORS.en;

const step = (usd: number, costPct: number | null, status = costPct === null ? "INSUFFICIENT_LIQUIDITY" : "TRADABLE") => ({ usd, costPct, status });

const view = (over: Partial<LiquidityView> = {}): LiquidityView => ({
  chain: "ethereum",
  token: "0x68749665ff8d2d112fa859aa293f07a622782f38",
  // An hour ago: fresh, so no age is shown.
  checkedAt: new Date(Date.now() - 3_600_000).toISOString(),
  stale: false,
  steps: [step(10, 0.06), step(100, 0.09), step(1_000, 0.18), step(10_000, 0.4)],
  comfortableUsd: 10_000,
  limitUsd: 10_000,
  limitPct: 1.5,
  testedUpToUsd: 10_000,
  grade: "deep",
  buyUsd: 100,
  buyCostPct: 0.09,
  marketMaker: false,
  poolsUsd: null,
  volume24hUsd: null,
  queued: false,
  wait: null,
  ...over,
});

beforeEach(() => setLocale("en"));

describe("chip label", () => {
  it("says how far a deep or ok token is comfortable", () => {
    expect(chipLabel(chipModel(view()), t)).toBe("Deep · up to $10K+");
    expect(chipLabel(chipModel(view({ grade: "ok", comfortableUsd: 1_000 })), t)).toBe("OK · up to $1K");
  });

  it("names the largest buy a thin token takes", () => {
    expect(chipLabel(chipModel(view({ grade: "thin", comfortableUsd: null, limitUsd: 100 })), t)).toBe("Thin · $100 max");
  });

  it("keeps the grade alone when no size is known for it", () => {
    expect(chipLabel(chipModel(view({ grade: "ok", comfortableUsd: null })), t)).toBe("OK");
    expect(chipLabel(chipModel(view({ grade: "thin", limitUsd: null })), t)).toBe("Thin");
  });

  it("has a plain word for each grade without a size", () => {
    const words: [LiquidityGrade, string][] = [
      ["none", "Not buyable"],
      ["closed", "Market closed"],
    ];
    for (const [grade, word] of words) expect(chipLabel(chipModel(view({ grade })), t)).toBe(word);
  });

  it("says Measuring only while a token waits with nothing measured yet, with its place in the queue", () => {
    expect(chipLabel(chipModel(view({ queued: true, steps: [], grade: "unknown", checkedAt: null })), t)).toBe("Measuring…");
    expect(chipLabel(chipModel(view({ queued: true, position: 3, steps: [], grade: "unknown", checkedAt: null })), t)).toBe("Measuring… · #3 in queue");
  });

  it("keeps showing the last profile while it is measured again, the dot saying so", () => {
    const again = chipModel(view({ queued: true }));
    expect(chipLabel(again, t)).toBe("Deep · up to $10K+");
    expect(again.refreshing).toBe(true);
    expect(chipModel(view()).refreshing).toBe(false);
  });

  it("says how old a profile is once it is older than six hours", () => {
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    expect(chipLabel(chipModel(view({ checkedAt: hoursAgo(5) })), t)).toBe("Deep · up to $10K+");
    expect(chipLabel(chipModel(view({ checkedAt: hoursAgo(8) })), t)).toBe("Deep · up to $10K+ · 8h");
    expect(chipLabel(chipModel(view({ checkedAt: hoursAgo(30), stale: true, grade: "unknown", queued: true })), t)).toBe("Outdated · 30h");
  });

  it("names pools as context, not a quote, when nothing was measured", () => {
    const none = { steps: [], grade: "unknown" as const, checkedAt: null, comfortableUsd: null, limitUsd: null, testedUpToUsd: null };
    expect(chipLabel(chipModel(view({ ...none, poolsUsd: 1_200_000 })), t)).toBe("Not measured · pools $1.2M, not a quote");
    expect(chipLabel(chipModel(view({ ...none, poolsUsd: 1_200_000, queued: true })), t)).toBe("Measuring…");
  });

  it("never grades an old measurement: it is outdated, and muted", () => {
    const stale = chipModel(view({ stale: true, grade: "unknown" }));
    expect(chipLabel(stale, t)).toBe("Outdated");
    expect(stale.muted).toBe(true);
  });

  it("says Not measured for a token with no profile or no steps", () => {
    expect(chipLabel(chipModel(undefined), t)).toBe("Not measured");
    expect(chipLabel(chipModel(view({ steps: [], grade: "unknown", checkedAt: null, comfortableUsd: null, limitUsd: null, testedUpToUsd: null })), t)).toBe(
      "Not measured",
    );
  });

  it("claims nothing above the largest size tested", () => {
    const beyond = chipModel(view({ grade: "unknown", buyUsd: 50_000, buyCostPct: null }));
    expect(chipLabel(beyond, t)).toBe("Untested above $10K");
    expect(beyond.muted).toBe(true);
    // A buy between a size that fits and one that doesn't is not above what was tested.
    expect(chipLabel(chipModel(view({ grade: "unknown", buyUsd: 600, buyCostPct: null })), t)).toBe("Not measured at $600");
  });

  it("is quiet only when nothing is claimed", () => {
    for (const grade of ["deep", "ok", "thin", "none", "closed"] as const) expect(chipModel(view({ grade })).muted).toBe(false);
  });
});

describe("chip text", () => {
  it("splits the grade from its size, so the size can be shown quieter", () => {
    expect(chipText(chipModel(view()), t)).toEqual({ name: "Deep", detail: "up to $10K+" });
    expect(chipText(chipModel(view({ grade: "none" })), t)).toEqual({ name: "Not buyable", detail: null });
  });

  it("reads in Ukrainian too", () => {
    setLocale("uk");
    expect(chipText(chipModel(view()), TRANSLATORS.uk).name).toBe("Глибока");
    expect(chipLabel(chipModel(view({ queued: true, steps: [], grade: "unknown", checkedAt: null })), TRANSLATORS.uk)).toBe("Вимірюємо…");
  });
});

describe("a list's badge and its details", () => {
  const none = { steps: [], comfortableUsd: null, limitUsd: null, testedUpToUsd: null, checkedAt: null };
  const badge = (profile: LiquidityView, state: "ready" | "failed" = "ready") => badgeText(lookupChipModel(profile, state), t);

  it("is a word, without the size, the age or the pools", () => {
    expect(badge(view())).toBe("Deep");
    expect(badge(view({ grade: "ok" }))).toBe("OK");
    expect(badge(view({ grade: "thin" }))).toBe("Thin");
    expect(badge(view({ grade: "closed" }))).toBe("Closed");
  });

  it("never gives a missing measurement a grade's word, and keeps the reasons apart", () => {
    expect(badge(view({ ...none, grade: "unknown", poolsUsd: 2_350_000 }))).toBe("N/A");
    expect(badge(view({ grade: "unknown", testedUpToUsd: 1_000, buyUsd: 5_000 }))).toBe("Untested");
    expect(badge(view({ stale: true }))).toBe("Outdated");
    expect(badge(view(), "failed")).toBe("No answer");
  });

  it("names a measured depth only when quotes gave one: pools never stand in for it", () => {
    const depth = (profile: LiquidityView) => depthText(chipModel(profile), profile, t);
    expect(depth(view())).toBe("Up to $10K+");
    expect(depth(view({ grade: "thin", limitUsd: 100 }))).toBe("$100 max");
    expect(depth(view({ grade: "unknown", testedUpToUsd: 1_000, buyUsd: 5_000 }))).toBe("Tested up to $1K");
    expect(depth(view({ ...none, grade: "unknown", poolsUsd: 2_350_000 }))).toBeNull();
    expect(depth(view({ stale: true }))).toBeNull();
  });
});

describe("ladder rows", () => {
  const steps = [step(10, 0.35), step(100, 0.45), step(1_000, 1.2), step(10_000, null), step(100_000, null, "MARKET_CLOSED")];

  it("marks the smallest size that covers one buy", () => {
    expect(ladderRows(steps, 100).map((r) => r.covers)).toEqual([false, true, false, false, false]);
    expect(ladderRows(steps, 150).map((r) => r.covers)).toEqual([false, false, true, false, false]);
  });

  it("marks none when the buy is above every size", () => {
    expect(ladderRows(steps, 1_000_000).some((r) => r.covers)).toBe(false);
  });

  it("flags what costs more than comfortable, and a closed market apart from no fill", () => {
    const rows = ladderRows(steps, 10);
    expect(rows.map((r) => r.dear)).toEqual([false, false, true, true, true]);
    expect(rows.map((r) => r.closed)).toEqual([false, false, false, false, true]);
  });
});

describe("a picker row's label (issue #65)", () => {
  it("says the check failed, never 'Not measured', when the lookup failed", () => {
    expect(lookupChipModel(view(), "failed")).toMatchObject({ tone: "failed", usd: null, muted: true });
    expect(chipLabel(lookupChipModel(undefined, "failed"), t)).toBe(t("liquidity.failed"));
    expect(chipLabel(lookupChipModel(view(), "ready"), t)).toBe(chipLabel(chipModel(view()), t));
  });
});

describe("a wait has its reason", () => {
  it("names it with the next try, and an earlier profile doesn't pulse meanwhile", () => {
    const wait = { why: "budget", until: "2026-12-18T00:00:00.000Z" } as const;
    const label = chipLabel(chipModel(view({ steps: [], checkedAt: null, queued: true, position: 3, wait })), TRANSLATORS.en);
    expect(label).toMatch(/^Not measured · daily limit, next at \d\d:\d\d/);
    expect(chipModel(view({ queued: true, wait })).refreshing).toBe(false);
  });
});
