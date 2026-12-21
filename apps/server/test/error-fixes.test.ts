import { readFileSync } from "node:fs";
import {
  errorCodeInfo,
  ERROR_CODES,
  errorCodePath,
  failureFactsOf,
  searchErrorCodes,
  suggestFixes,
  suggestionAllowed,
  type FixContext,
  type LimitHit,
} from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { applyLimits } from "../src/engine/limits.ts";

const ctx = (patch: Partial<FixContext> = {}): FixContext => ({
  strategyId: "s1",
  basketId: "b1",
  repeats: 1,
  outsideSession: false,
  otherIssuers: false,
  feeFloorUsd: 5,
  ...patch,
  settings: {
    slippageBps: 100,
    retryMinutes: 30,
    maxPriceImpactBps: 300,
    maxFeePct: 2,
    maxTradeUsd: null,
    minTradeUsd: null,
    dailyCapUsd: null,
    minLiquidityUsd: 50_000,
    "stockRules.maxPremiumPct": 2,
    "stockRules.maxLastClosePremiumPct": null,
    ...patch.settings,
  },
});
const ids = (code: string, text: string | null, c: Partial<FixContext> = {}, usd: number | null = null) =>
  suggestFixes(code, failureFactsOf({ text, usd }), ctx(c)).map((f) => `${f.best ? "*" : ""}${f.id}${f.setting?.suggested ? `=${f.setting.suggested}` : ""}`);

const PREMIUM = "Deferred: NVDA: DEX price is 4.00% above the share price ($180.00), limit 2%; returned to the pot";

describe("failureFactsOf", () => {
  it("reads the measured value and the limit from the engine's own texts", () => {
    expect(failureFactsOf({ text: PREMIUM })).toMatchObject({ limit: "premium", unit: "pct", measured: 4, allowed: 2 });
    expect(failureFactsOf({ text: "Price impact 4.20% exceeds the 3.00% limit", usd: 50 })).toMatchObject({
      limit: "price_impact",
      measured: 4.2,
      allowed: 3,
      buyUsd: 50,
    });
    expect(
      failureFactsOf({
        text: "Quote pays $1.80 for $2.00, more than 3.00% below our own prices; on a buy this small that is the route's fixed cost: about $6.67 or more per buy would pass",
      }),
    ).toMatchObject({ limit: "below_market", measured: 10, allowed: 3, buyUsd: 2, passesFromUsd: 6.67 });
    expect(failureFactsOf({ text: "fee ~$0.50 is too high for a $10.00 buy (over the 2% limit, $0.20)" })).toMatchObject({
      limit: "fee",
      measured: 5,
      allowed: 2,
      passesFromUsd: 25,
    });
    expect(failureFactsOf({ text: "Liquidity $12,000 is below the $50,000 minimum" })).toMatchObject({ limit: "liquidity", measured: 12_000, allowed: 50_000 });
    expect(failureFactsOf({ text: "Simulation failed" })).toBeNull();
    expect(failureFactsOf({ text: null })).toBeNull();
  });

  it("reads the engine's own numbers first, and the text only for what they leave out", () => {
    const hit = (kind: LimitHit["kind"], measured: number | null, limit: number, unit: LimitHit["unit"] = "pct") =>
      failureFactsOf({ text: "any wording", usd: 12, limitHit: { kind, measured, limit, unit } });
    expect(hit("price_impact", 4.2, 3)).toEqual({ limit: "price_impact", unit: "pct", measured: 4.2, allowed: 3, buyUsd: 12, passesFromUsd: null });
    expect(hit("own_price", 10, 3)).toMatchObject({ limit: "below_market", measured: 10, allowed: 3 });
    expect(hit("stock_premium", 4, 2)).toMatchObject({ limit: "premium", measured: 4, allowed: 2 });
    expect(hit("last_close_premium", 4, 2)).toMatchObject({ limit: "last_close_premium" });
    expect(hit("network_fee", 5, 2)).toMatchObject({ limit: "fee", measured: 5, allowed: 2 });
    expect(hit("liquidity", 12_000, 50_000, "usd")).toMatchObject({ limit: "liquidity", unit: "usd", measured: 12_000 });
    expect(hit("slippage", null, 1)).toMatchObject({ limit: "slippage", measured: null, allowed: 1 });
    // The smallest buy that would pass is only in the words.
    expect(
      failureFactsOf({
        text: "fee ~$0.50 is too high for a $10.00 buy (over the 2% limit, $0.20)",
        limitHit: { kind: "network_fee", measured: 5.01, limit: 2, unit: "pct" },
      }),
    ).toMatchObject({ measured: 5.01, buyUsd: 10, passesFromUsd: 25 });
  });

  it("the wording it reads is still the wording buy-checks.ts writes", () => {
    const source = readFileSync(new URL("../src/engine/buy-checks.ts", import.meta.url), "utf8");
    for (const part of [
      "% exceeds the ",
      "% below our own prices",
      " or more per buy would pass",
      "% above the share price ($",
      "% above the last close ($",
      "), limit ",
      " is too high for a ",
      " buy (over the ",
    ])
      expect(source, part).toContain(part);
  });

  it("tells the strategy's daily cap from the global one, as limits.ts words them", () => {
    const base = {
      amountIn: 100n,
      usdIn: 10,
      depositUsd: null,
      minDepositUsd: null,
      minTradeUsd: null,
      maxTradeUsd: null,
      liquidityCapUsd: null,
      globalMaxTradeUsd: null,
    };
    const own = applyLimits({ ...base, dailyCapUsd: 1_500, spentTodayUsd: 1_500, globalDailyCapUsd: null, globalSpentTodayUsd: 0 });
    const global = applyLimits({ ...base, dailyCapUsd: null, spentTodayUsd: 0, globalDailyCapUsd: 50, globalSpentTodayUsd: 50 });
    expect(own.ok ? null : failureFactsOf({ text: own.reason })).toMatchObject({ limit: "daily_cap", allowed: 1_500 });
    expect(global.ok ? null : failureFactsOf({ text: global.reason })).toMatchObject({ limit: "global_daily_cap", allowed: 50 });
  });
});

describe("suggestFixes", () => {
  it("premium outside the session: wait first, then the limit, then the token", () => {
    expect(ids("DVF-BUY-011", PREMIUM, { repeats: 9, outsideSession: true })).toEqual(["*wait_session", "replace_token", "raise_premium=5"]);
    expect(ids("DVF-BUY-011", PREMIUM, { repeats: 9, outsideSession: true, otherIssuers: true })).toEqual(["*wait_session", "other_issuer", "raise_premium=5"]);
  });

  it("premium that repeats while the market is open: another issuer beats paying more", () => {
    // Production, 2026-12 (IBMx, 12 times; in the end IBMon was bought): the limit comes last, and says what it costs.
    const ibm = "Deferred: IBM: DEX price is 4.05% above the share price ($300.00), limit 2%; returned to the pot";
    expect(ids("DVF-BUY-011", ibm, { repeats: 12, otherIssuers: true })).toEqual(["*other_issuer", "wait_retry", "raise_premium=5"]);
    expect(suggestFixes("DVF-BUY-011", failureFactsOf({ text: ibm }), ctx()).at(-1)!.tradeoff).toBe("You buy sooner, but pay up to 5% above the share price.");
  });

  it("a premium limit raised since needs no raising, and a huge premium is never suggested as a limit", () => {
    expect(ids("DVF-BUY-011", PREMIUM, { settings: { "stockRules.maxPremiumPct": 5 } })).toEqual(["*wait_retry", "replace_token"]);
    expect(ids("DVF-BUY-011", PREMIUM.replace("4.00%", "40.00%"))).toEqual(["*wait_retry", "replace_token"]);
  });

  it("slippage: waiting is best once; when it repeats, trying longer comes before a looser limit, never past 3%", () => {
    expect(ids("DVF-BUY-004", null)).toEqual(["*wait_retry", "raise_slippage=150"]);
    expect(ids("DVF-BUY-004", null, { repeats: 6 })).toEqual(["*longer_retry=60", "raise_slippage=150", "replace_token"]);
    expect(ids("DVF-BUY-004", null, { repeats: 6, settings: { retryMinutes: 60 } })).toEqual(["*raise_slippage=150", "replace_token", "wait_retry"]);
    expect(ids("DVF-BUY-004", null, { repeats: 6, settings: { retryMinutes: 60, slippageBps: 300 } })).toEqual(["*replace_token", "wait_retry"]);
    // Tighter than ordinary drift: a protection mode sets the limits together.
    expect(ids("DVF-BUY-004", null, { repeats: 6, settings: { retryMinutes: 10, slippageBps: 50 } })).toEqual([
      "*protection_mode",
      "longer_retry=60",
      "replace_token",
    ]);
  });

  it("a venue that keeps failing: the engine tries around it, so trying longer comes before another token", () => {
    expect(ids("DVF-BUY-005", null, { repeats: 6 })).toEqual(["*longer_retry=60", "replace_token", "wait_retry"]);
    expect(ids("DVF-BUY-005", null, { repeats: 6, settings: { retryMinutes: 60 } })).toEqual(["*replace_token", "wait_retry"]);
    expect(suggestionAllowed("retryMinutes", 61, 30)).toBe(false);
    expect(suggestionAllowed("protectionMode", 1, null)).toBe(false);
  });

  it("price impact: a smaller buy sized from the measurement, inside the strategy's own bounds", () => {
    const text = "Price impact 6.00% exceeds the 3.00% limit";
    expect(ids("DVF-BUY-008", text, { repeats: 4 }, 200)).toEqual(["*smaller_buys=90", "replace_token"]);
    expect(ids("DVF-BUY-008", text, { repeats: 4, settings: { minTradeUsd: 100 } }, 200)).toEqual(["*replace_token"]);
    const smaller = suggestFixes("DVF-BUY-008", failureFactsOf({ text, usd: 200 }), ctx({ repeats: 4 }))[0]!;
    expect(smaller.tradeoff).toMatch(/every token/);
  });

  it("price impact: no smaller buy under what the network fee allows, nor when that is not known: the cap would stop every token", () => {
    const text = "Price impact 6.00% exceeds the 3.00% limit";
    expect(ids("DVF-BUY-008", text, { repeats: 4, feeFloorUsd: 91 }, 200)).toEqual(["*replace_token"]);
    expect(ids("DVF-BUY-008", text, { repeats: 4, feeFloorUsd: null }, 200)).toEqual(["*replace_token"]);
    expect(ids("DVF-BUY-008", text, { repeats: 4, feeFloorUsd: 90 }, 200)).toEqual(["*smaller_buys=90", "replace_token"]);
  });

  it("a transfer with money in transit always opens the transfer, whoever's it is", () => {
    expect(suggestFixes("DVF-BRG-005", null, null)).toMatchObject([{ id: "open_transfer", best: true, href: "/activity?transfers=1" }]);
    expect(suggestFixes("DVF-BRG-005", null, ctx())).toMatchObject([{ id: "open_transfer", href: "/activity?transfers=1&strategy=s1" }]);
  });

  it("a value past what a suggestion may name is refused, whatever a link says", () => {
    const { settings } = ctx();
    for (const [field, value] of [
      ["slippageBps", 5_000],
      ["slippageBps", 301],
      ["maxPriceImpactBps", 501],
      ["maxFeePct", 11],
      ["stockRules.maxPremiumPct", 50],
      ["stockRules.maxLastClosePremiumPct", 50],
      ["minLiquidityUsd", 1],
      ["dailyCapUsd", 1_000_000],
      // A smallest buy that no batch reaches would quietly stop the strategy.
      ["minTradeUsd", 999_999],
    ] as const)
      expect(suggestionAllowed(field, value, settings[field] ?? null), `${field} ${value}`).toBe(false);
    // A cap on the buy is only ever lowered.
    expect(suggestionAllowed("maxTradeUsd", 1_000, 100)).toBe(false);
    expect(suggestionAllowed("maxTradeUsd", 90, 100)).toBe(true);
    expect(suggestionAllowed("slippageBps", 300, 100)).toBe(true);
    expect(suggestionAllowed("minLiquidityUsd", 25_000, 50_000)).toBe(true);
    expect(suggestionAllowed("minTradeUsd", 7, null)).toBe(true);
    // Lowering one the owner set high stays possible.
    expect(suggestionAllowed("minTradeUsd", 400, 500)).toBe(true);
  });

  it("a buy too small for the route or its fee: letting the money gather is best", () => {
    const small = "Quote pays $1.80 for $2.00, more than 3.00% below our own prices; about $6.67 or more per buy would pass";
    expect(ids("DVF-BUY-016", small, { repeats: 9 })).toEqual(["*wait_gather", "larger_buys=7"]);
    expect(ids("DVF-FND-003", "fee ~$0.50 is too high for a $10.00 buy (over the 2% limit, $0.20)", { repeats: 9 })).toEqual(["*wait_gather", "raise_fee=5.5"]);
  });

  it("a pool far below our own prices, no small buy: never a looser limit, whatever the size", () => {
    // On-chain routes are held to impact, the pools' fees and 1% together (engine/buy-checks.ts): the limit read here is their sum.
    const stale = {
      text: "Quote pays $50.00 for $100.00, more than 4.00% below our own prices",
      limitHit: { kind: "own_price", measured: 50, limit: 4, unit: "pct" },
    } as const;
    expect(failureFactsOf(stale)).toMatchObject({ limit: "below_market", measured: 50, allowed: 4, buyUsd: 100, passesFromUsd: null });
    expect(ids("DVF-BUY-016", stale.text)).toEqual(["*wait_retry"]);
    expect(ids("DVF-BUY-016", stale.text, { repeats: 6 })).toEqual(["*replace_token", "wait_retry"]);
  });

  it("an on-chain failure of unknown cause never suggests more slippage", () => {
    expect(ids("DVF-TX-006", 'On-chain failure (swap): {"InstructionError":[3,{"Custom":6020}]}', { repeats: 5 })).toEqual(["*replace_token", "wait_retry"]);
  });

  it("every code: at most three, exactly one best, and a setting link that names the strategy, the field and the value", () => {
    for (const info of ERROR_CODES)
      for (const repeats of [1, 5]) {
        const fixes = suggestFixes(info.code, null, ctx({ repeats }));
        expect(fixes.length, info.code).toBeLessThanOrEqual(3);
        expect(fixes.filter((f) => f.best).length, info.code).toBe(fixes.length ? 1 : 0);
      }
    const link = suggestFixes("DVF-BUY-011", failureFactsOf({ text: PREMIUM }), ctx()).find((f) => f.id === "raise_premium")!.href;
    expect(link).toBe("/strategies?edit=s1&set=stockRules.maxPremiumPct&value=5");
  });
});

describe("searchErrorCodes", () => {
  const first = (q: string) => searchErrorCodes(q)[0]?.code;
  it.each([
    ["DVF-BUY-004", "DVF-BUY-004"],
    ["6001", "DVF-BUY-004"],
    ["0x1771", "DVF-BUY-004"],
    ["custom program error: 0x1771", "DVF-BUY-004"],
    ["custom program error 6001", "DVF-BUY-004"],
    ['Simulation failed (swap): {"InstructionError":[3,{"Custom":6001}]}', "DVF-BUY-004"],
    ["InstructionError [3, Custom 6001]", "DVF-BUY-004"],
    ["slippage", "DVF-BUY-004"],
    ["6020", "DVF-TX-006"],
    ["0x1784", "DVF-TX-006"],
    ["custom program error: 0x1784", "DVF-TX-006"],
    ["InstructionError [3, Custom 6020]", "DVF-TX-006"],
    ["swap expired", "DVF-TX-004"],
    ["transfer expired", "DVF-TX-004"],
    ["code -32002", "DVF-TX-008"],
    ["Quote is older than 30 seconds", "DVF-BUY-019"],
    ["429", "DVF-RPC-001"],
  ])("%s", (query, code) => expect(first(query)).toBe(code));

  it("an empty query lists everything, nonsense nothing, and the reader's own language counts", () => {
    expect(searchErrorCodes("  ")).toHaveLength(ERROR_CODES.length);
    expect(searchErrorCodes("zzzz qqqq")).toEqual([]);
    expect(searchErrorCodes("прослизання", (i) => (i.code === "DVF-BUY-004" ? "Ціна зрушила (прослизання)" : "")).map((i) => i.code)).toEqual(["DVF-BUY-004"]);
  });

  it("the entry of 6020 says its cause is unknown, and links are stable", () => {
    expect(errorCodeInfo("DVF-TX-006").notes.join(" ")).toMatch(/cause is not known/);
    expect(errorCodePath("DVF-BUY-004")).toBe("/help/errors#DVF-BUY-004");
  });
});
