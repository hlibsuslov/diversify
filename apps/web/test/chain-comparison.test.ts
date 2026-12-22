/** The words of the chain comparison: one state and one reason per option, and nothing claimed that wasn't measured. */
import { beforeEach, describe, expect, it } from "vitest";
import type { Placement, PlacementOption } from "@diversify/shared";
import { compareRequest, legendText, noteText, splitOptions, stateText } from "../src/components/common/chain-comparison-model.ts";
import { placementLine } from "../src/features/baskets/row-placement.tsx";
import { setLocale, TRANSLATORS } from "../src/lib/i18n/core.ts";

const t = TRANSLATORS.en;
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;

const option = (over: Partial<PlacementOption> = {}): PlacementOption => ({
  chain: "ethereum",
  address: addr(1),
  symbol: "NVDAon",
  issuer: "ondo",
  kind: "stock",
  eligible: true,
  recommended: false,
  costPct: { impact: 0.1, network: 0.1, funding: 0, total: 0.2 },
  liquidityUsd: null,
  checks: [],
  state: "fine",
  why: null,
  native: true,
  comfortableUsd: 1_000,
  comfortableAtMax: false,
  checkedAt: null,
  session: null,
  premiumPct: null,
  minBuy: null,
  betterVenue: null,
  queued: false,
  position: null,
  ...over,
});
const fails = (code: NonNullable<PlacementOption["why"]>["code"], usd: number | null = null, pct: number | null = null, n = 2) =>
  option({ address: addr(n), state: "fails", eligible: false, why: { code, usd, pct, text: "" } });
const best = option({
  chain: "solana",
  issuer: "xstocks",
  symbol: "NVDAx",
  state: "best",
  recommended: true,
  costPct: { impact: 0.05, network: 0, funding: 0, total: 0.05 },
});

beforeEach(() => setLocale("en"));

describe("state", () => {
  it("the winner, how much more a fitting one costs, or the one reason", () => {
    expect(stateText(best, best, t)).toBe("Engine's choice");
    expect(stateText(option(), best, t)).toBe("0.15% more");
    expect(stateText(option({ costPct: best.costPct }), best, t)).toBe("Fits too");
    expect(stateText(fails("too_large", 100), best, t)).toBe("Fills up to $100");
    expect(stateText(fails("network_fee", 12), best, t)).toBe("Fee needs a $12+ buy");
    expect(stateText(fails("small_pools"), best, t)).toBe("No market");
  });

  it("an option not measured leaves it to its liquidity chip", () => {
    expect(stateText(option({ state: "unmeasured", eligible: null, why: { code: "not_measured", usd: null, pct: null, text: "" } }), best, t)).toBeNull();
  });
});

describe("note", () => {
  it("says a premium past the noise and a venue that is off, else nothing", () => {
    expect(noteText(option({ premiumPct: 0.1 }), t)).toBeNull();
    expect(noteText(option({ premiumPct: 1.24 }), t)).toBe("+1.2% vs the share price");
    expect(noteText(option({ betterVenue: { venue: "kyberswap", gainPct: 1.5 } }), t)).toBe("KyberSwap, off here, pays 1.5% more");
    expect(noteText(option({ betterVenue: { venue: "jupiter-order", gainPct: null } }), t)).toBe("Only JupiterZ quotes it, and it is off here");
  });
});

it("more than two failing options fold; the token in hand never does", () => {
  const three = [best, fails("no_market", null, null, 2), fails("no_market", null, null, 3), fails("no_market", null, null, 4)];
  expect(splitOptions(three.slice(0, 3)).folded).toHaveLength(0);
  expect(splitOptions(three)).toMatchObject({ shown: [best], folded: three.slice(1) });
  expect(splitOptions(three, { chain: "ethereum", address: addr(4).toUpperCase().replace("0X", "0x") }).folded).toHaveLength(0);
});

it("a buy is asked at two digits, so a dragged weight rarely asks again", () => {
  expect(compareRequest({ chain: "bsc", address: addr(1) }, 33.33)).toEqual({ chain: "bsc", token: addr(1), buyUsd: 34 });
  expect(compareRequest({ chain: "bsc", address: addr(1) }, 0.2).buyUsd).toBe(1);
});

it("the legend says whether moving the money is counted, and that the US market is closed", () => {
  const placement = { buyUsd: 100, session: "closed" } as Placement;
  expect(legendText(placement, true, t)).toBe(
    "Cost of a $100 buy: price impact, network fee and moving the money. US market closed: stock prices can drift from the share.",
  );
  expect(legendText({ ...placement, session: null }, false, t)).toContain("isn't counted");
});

it("a row's line: a cheaper chain of the same issuer warns; another issuer's token is only mentioned", () => {
  const mine = option();
  const at = (winner: PlacementOption) => placementLine({ options: [winner, mine] } as Placement, "ethereum", mine.address, t);
  expect(at({ ...best, issuer: "ondo" })).toEqual({ tone: "warning", text: "Cheaper on Solana: about 0.05% per buy" });
  expect(at(best)).toEqual({ tone: "muted", text: "Cheaper: xStocks on Solana, about 0.05% per buy" });
});

describe("a row's line says cheaper only when it is", () => {
  const winner = { ...best, issuer: "ondo" };
  const line = (mine: PlacementOption) => placementLine({ options: [winner, mine] } as Placement, "ethereum", mine.address, t);

  it("the row's own failure comes first, however cheap the winner is", () => {
    expect(line(fails("too_large", 100))).toEqual({ tone: "warning", text: "Fills up to $100" });
  });

  it("nothing for a row that costs less, costs the same, or isn't measured", () => {
    const at = (total: number | null, eligible: boolean | null = true) => line(option({ eligible, costPct: { impact: total, network: 0, funding: 0, total } }));
    expect(at(0.02)).toBeNull();
    expect(at(0.05)).toBeNull();
    expect(at(0.052)).toBeNull(); // the same to the two digits shown
    expect(at(0.4, null)).toBeNull();
    expect(at(null, null)).toBeNull();
  });
});
