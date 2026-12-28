/** The words of the chain comparison: one state and one reason per option, and nothing claimed that wasn't measured. */
import { beforeEach, describe, expect, it } from "vitest";
import { ownSizeUsd, type Placement, type PlacementOption } from "@diversify/shared";
import {
  compareRequest,
  costUsdText,
  costWithPct,
  legendText,
  noneText,
  noteText,
  splitOptions,
  stateText,
} from "../src/components/common/chain-comparison-model.ts";
import { placementLine } from "../src/features/baskets/row-placement.tsx";
import { homeOption } from "../src/features/baskets/same-company.tsx";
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
  unlisted: false,
  queued: false,
  wait: null,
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
    expect(stateText(best, best, t, 100)).toBe("Engine's choice");
    expect(stateText(option(), best, t, 100)).toBe("$0.15 more");
    expect(stateText(option({ costPct: best.costPct }), best, t, 100)).toBe("Fits too");
    expect(stateText(fails("too_large", 100), best, t, 100)).toBe("Fills up to $100");
    expect(stateText(fails("network_fee", 12), best, t, 100)).toBe("Fee needs a $12+ buy");
    expect(stateText(fails("small_pools"), best, t, 100)).toBe("No market");
  });

  it("a stock quoted while its market is closed says so, and why nothing is recommended", () => {
    const at = (code: "market_closed" | "no_share_price", total: number | null = 0.4) =>
      option({ state: "unmeasured", eligible: null, why: { code, usd: null, pct: null, text: "" }, costPct: { impact: total, network: 0, funding: 0, total } });
    expect(stateText(at("market_closed"), undefined, t, 5)).toBe("Measured while the market is closed");
    expect(stateText(at("market_closed", null), undefined, t, 5)).toBeNull();
    const none = (...options: PlacementOption[]) => noneText({ options } as Placement, t);
    expect(none(at("market_closed"))).toBe("Nothing recommended now: measured while the market is closed.");
    expect(none(at("no_share_price"))).toBe("Nothing recommended: no current share price to check against.");
    expect(none(at("market_closed"), at("market_closed", null))).toBe("Nothing recommended yet: some options need a check.");
  });

  it("an option not measured leaves it to its liquidity chip", () => {
    expect(stateText(option({ state: "unmeasured", eligible: null, why: { code: "not_measured", usd: null, pct: null, text: "" } }), best, t, 100)).toBeNull();
  });
});

describe("same company on your chain", () => {
  const placed = (options: PlacementOption[]) => ({ kind: "stock", options }) as Placement;
  it("offers the first passing option the engine may choose, never an issuer the owner picks (ADR 0027)", () => {
    const backpack = option({ chain: "solana", symbol: "DKNG", issuer: "backpack", ownerPicked: true });
    const ondo = option({ chain: "solana", symbol: "DKNGon", address: addr(7) });
    expect(homeOption(placed([backpack]), "solana")).toBeUndefined();
    expect(homeOption(placed([backpack, ondo]), "solana")?.symbol).toBe("DKNGon");
  });
});

describe("note", () => {
  it("says an issuer the engine never chooses", () => {
    expect(noteText(option({ ownerPicked: true }), t)).toBe("Not vetted: your pick only");
    expect(noteText(option({}), t)).toBeNull();
  });

  it("says a premium past the noise and a venue that is off, else nothing", () => {
    expect(noteText(option({ premiumPct: 0.1 }), t)).toBeNull();
    expect(noteText(option({ unlisted: true }), t)).toBe("Not on the issuer's list any more");
    expect(noteText(option({ premiumPct: 1.24 }), t)).toBe("+1.2% vs the share price");
    expect(noteText(option({ betterVenue: { venue: "kyberswap", gainPct: 1.5 } }), t)).toBe("KyberSwap, off here, pays 1.5% more");
    expect(noteText(option({ betterVenue: { venue: "jupiter-order", gainPct: null } }), t)).toBe("Only JupiterZ quotes it, and it is off here");
  });

  it("says that a venue whose price is only read can't be bought at", () => {
    expect(noteText(option({ betterVenue: { venue: "cow", gainPct: 1.5 } }), t)).toBe("CoW Protocol quotes 1.5% more; price only, no buying there yet");
    expect(noteText(option({ betterVenue: { venue: "cow", gainPct: null } }), t)).toBe("Only CoW Protocol quotes it; price only, no buying there yet");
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
  expect(compareRequest({ chain: "bsc", address: addr(1) }, 0.234).buyUsd).toBe(ownSizeUsd(0.234));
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
  const at = (winner: PlacementOption) => placementLine({ options: [winner, mine], buyUsd: 100 } as Placement, "ethereum", mine.address, t);
  expect(at({ ...best, issuer: "ondo" })).toEqual({ tone: "warning", text: "Cheaper on Solana: about $0.05 (0.05%) per buy" });
  expect(at(best)).toEqual({ tone: "muted", text: "Cheaper: xStocks on Solana, about $0.05 (0.05%) per buy" });
});

describe("a row's line says cheaper only when it is", () => {
  const winner = { ...best, issuer: "ondo" };
  const line = (mine: PlacementOption) => placementLine({ options: [winner, mine], buyUsd: 100 } as Placement, "ethereum", mine.address, t);

  it("the row's own failure comes first, however cheap the winner is", () => {
    expect(line(fails("too_large", 100))).toEqual({ tone: "warning", text: "Fills up to $100" });
  });

  it("nothing for a row that costs less, or costs the same", () => {
    const at = (total: number | null, eligible: boolean | null = true) => line(option({ eligible, costPct: { impact: total, network: 0, funding: 0, total } }));
    expect(at(0.02)).toBeNull();
    expect(at(0.05)).toBeNull();
    expect(at(0.052)).toBeNull(); // the same to the two digits shown
  });

  it("a token the rules can't judge yet says it isn't recommended, and why", () => {
    const waits = (code: NonNullable<PlacementOption["why"]>["code"], total: number | null) =>
      line(
        option({
          eligible: null,
          state: "unmeasured",
          why: { code, usd: null, pct: null, text: "" },
          costPct: { impact: total, network: 0, funding: 0, total },
        }),
      );
    expect(waits("not_measured", null)).toEqual({ tone: "muted", text: "Not recommended yet: Not measured" });
    expect(waits("market_closed", 0.4)).toEqual({ tone: "muted", text: "Not recommended yet: Measured while the market is closed" });
    expect(waits("no_share_price", 0.4)).toEqual({ tone: "muted", text: "Not recommended yet: No share price" });
  });
});

describe("cost", () => {
  it("in dollars first: cents for a small buy, never a false zero", () => {
    expect(costUsdText(1.86, 10)).toBe("$0.19");
    expect(costUsdText(0.05, 5)).toBe("< $0.01");
    expect(costUsdText(null, 5)).toBe("—");
    expect(costWithPct(1.86, 10)).toBe("$0.19 (1.86%)");
  });

  it("how much more a fitting option costs is money at this buy's size", () => {
    expect(stateText(option(), best, t, 10)).toBe("$0.02 more");
    expect(stateText(option(), best, t, 3)).toBe("< $0.01 more");
  });
});
