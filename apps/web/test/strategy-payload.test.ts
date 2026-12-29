/**
 * What Save sends for a given set of choices. The expected objects were captured from the form code before the strategy window was
 * redesigned (stage 04a): a redesign may change how the choices are shown, never what is sent for them.
 */
import { describe, expect, it } from "vitest";
import type { Strategy } from "@diversify/shared";
import { buildStrategies } from "../src/dev/mock-data.ts";
import { feePatch, timingPatch } from "../src/features/strategies/speed-presets.ts";
import { buildInput, draftFromStrategy, emptyDraft, newStrategyDraft, type StrategyDraft } from "../src/features/strategies/strategy-draft.ts";

const mock = (id: string): Strategy => {
  const s = buildStrategies().find((x) => x.id === id);
  if (!s) throw new Error(`no mock strategy ${id}`);
  // The rotation start is relative to now in the mock; pin it so the payload is stable.
  return s.allocation.mode === "rotation" ? { ...s, allocation: { ...s.allocation, anchor: "2026-01-05T00:00:00.000Z" } } : s;
};

const payload = (d: StrategyDraft) => {
  const { input, errors } = buildInput(d);
  expect(errors).toEqual({});
  return input;
};

describe("the strategy payload", () => {
  it("a new strategy on its own address with the defaults", () => {
    // Since stage 04c a new strategy sends its purchases to an address the owner picks: the only change to this payload.
    const d = { ...newStrategyDraft(), name: "Blue chips · On deposit · Economy", basketId: "b_blue", forwardTo: "0x5ad3b8e1c72f94a06db3e5c1f8a790d24b6c3e1f" };
    expect(payload(d)).toMatchInlineSnapshot(`
      {
        "allocation": {
          "basketId": "b_blue",
          "mode": "basket",
        },
        "catchUpBps": 0,
        "dailyCapUsd": null,
        "depositChains": [],
        "destination": {
          "address": "0x5ad3b8e1c72f94a06db3e5c1f8a790d24b6c3e1f",
          "delivery": "direct_or_forward",
          "mode": "forward",
        },
        "dex": "auto",
        "enabled": false,
        "executionMode": "adaptive",
        "feeLevel": "economy",
        "feePolicy": "individual",
        "gasWaitHours": 0,
        "maxAssetsPerBuy": "auto",
        "maxFeePct": 1,
        "maxLegFeePct": null,
        "maxPriceImpactBps": 300,
        "maxTradeUsd": null,
        "minBatchUsd": null,
        "minDepositUsd": null,
        "minLiquidityUsd": null,
        "minTradeUsd": null,
        "name": "Blue chips · On deposit · Economy",
        "onClose": "ask",
        "percentBps": 10000,
        "pricingPolicy": "ANY_TIME_DEX",
        "retryMinutes": 30,
        "schedule": {
          "mode": "per_deposit",
        },
        "slippageBps": 100,
        "stockRules": {
          "closedMarket": "wait",
          "maxLastClosePremiumPct": null,
          "maxPremiumPct": 2,
          "tradingHours": "any",
        },
        "triggerAssets": [
          "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
          "0xdac17f958d2ee523a2206206994597c13d831ec7",
        ],
        "unavailableFunds": "keep",
        "walletId": "new-address",
      }
    `);
  });

  it("a new strategy without an address to send to cannot be saved; keeping in the wallet is the explicit way out", () => {
    const d = { ...newStrategyDraft(), name: "No address yet", basketId: "b_blue" };
    const { input, errors } = buildInput(d);
    expect(input).toBeNull();
    expect(Object.keys(errors)).toEqual(["forwardTo"]);
    expect(buildInput({ ...d, destMode: "hold" }).input?.destination).toEqual({ mode: "hold" });
  });

  it("an existing wallet, a fractional share, a rotation, daily timing, standard fee and a forward destination", () => {
    const d: StrategyDraft = {
      ...emptyDraft("w_eth1"),
      ...timingPatch("daily"),
      ...feePatch("standard"),
      name: "Rotation",
      addressMode: "existing",
      percent: "37.5",
      allocMode: "rotation",
      rotationPeriod: "month",
      rotationBasketIds: ["b_blue", "b_defi"],
      rotationAnchor: "2026-02-01",
      destMode: "forward",
      forwardTo: " 0x1111111111111111111111111111111111111111 ",
      delivery: "direct_or_defer",
    };
    expect(payload(d)).toMatchInlineSnapshot(`
      {
        "allocation": {
          "anchor": "2026-02-01T00:00:00.000Z",
          "basketIds": [
            "b_blue",
            "b_defi",
          ],
          "mode": "rotation",
          "period": "month",
        },
        "catchUpBps": 0,
        "dailyCapUsd": null,
        "depositChains": [],
        "destination": {
          "address": "0x1111111111111111111111111111111111111111",
          "delivery": "direct_or_defer",
          "mode": "forward",
        },
        "dex": "auto",
        "enabled": false,
        "executionMode": "adaptive",
        "feeLevel": "standard",
        "feePolicy": "individual",
        "gasWaitHours": 0,
        "maxAssetsPerBuy": "auto",
        "maxFeePct": 2,
        "maxLegFeePct": null,
        "maxPriceImpactBps": 300,
        "maxTradeUsd": null,
        "minBatchUsd": 10,
        "minDepositUsd": null,
        "minLiquidityUsd": null,
        "minTradeUsd": null,
        "name": "Rotation",
        "onClose": "ask",
        "percentBps": 3750,
        "pricingPolicy": "ANY_TIME_DEX",
        "retryMinutes": 30,
        "schedule": {
          "atUtc": "03:00",
          "every": "day",
          "mode": "interval",
          "weekday": 1,
        },
        "slippageBps": 100,
        "stockRules": {
          "closedMarket": "wait",
          "maxLastClosePremiumPct": null,
          "maxPremiumPct": 2,
          "tradingHours": "any",
        },
        "triggerAssets": [
          "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
          "0xdac17f958d2ee523a2206206994597c13d831ec7",
        ],
        "unavailableFunds": "keep",
        "walletId": "w_eth1",
      }
    `);
  });

  it("a pot threshold, fast fee, any token with the coin and tuned advanced fields", () => {
    const d: StrategyDraft = {
      ...emptyDraft("w_eth1"),
      ...timingPatch("pot"),
      ...feePatch("fast"),
      name: "Pot",
      addressMode: "existing",
      percent: "100",
      basketId: "b_blue",
      triggerMode: "any",
      triggerNative: true,
      catchUpBps: 5000,
      maxAssetsPerBuy: "all",
      executionMode: "economy",
      thresholdUsd: "40",
      feePolicy: "hybrid",
      maxLegFeePct: "4,5",
      minDepositUsd: "5",
      minTradeUsd: "1.5",
      maxTradeUsd: "500",
      dailyCapUsd: "1000",
      minLiquidityUsd: "25000",
      maxImpactPct: "2.5",
      dex: "uniswap-v3",
      unavailableFunds: "redistribute",
    };
    expect(payload(d)).toMatchInlineSnapshot(`
      {
        "allocation": {
          "basketId": "b_blue",
          "mode": "basket",
        },
        "catchUpBps": 5000,
        "dailyCapUsd": 1000,
        "depositChains": [],
        "destination": {
          "mode": "hold",
        },
        "dex": "uniswap-v3",
        "enabled": false,
        "executionMode": "economy",
        "feeLevel": "fast",
        "feePolicy": "hybrid",
        "gasWaitHours": 0,
        "maxAssetsPerBuy": "all",
        "maxFeePct": 3,
        "maxLegFeePct": 4.5,
        "maxPriceImpactBps": 250,
        "maxTradeUsd": 500,
        "minBatchUsd": null,
        "minDepositUsd": 5,
        "minLiquidityUsd": 25000,
        "minTradeUsd": 1.5,
        "name": "Pot",
        "onClose": "ask",
        "percentBps": 10000,
        "pricingPolicy": "ANY_TIME_DEX",
        "retryMinutes": 30,
        "schedule": {
          "minBatchUsd": 40,
          "mode": "threshold",
        },
        "slippageBps": 150,
        "stockRules": {
          "closedMarket": "wait",
          "maxLastClosePremiumPct": null,
          "maxPremiumPct": 2,
          "tradingHours": "any",
        },
        "triggerAssets": [
          "*",
          "native",
        ],
        "unavailableFunds": "redistribute",
        "walletId": "w_eth1",
      }
    `);
  });

  it("a weekly custom time with stocks bought around the clock on the last close", () => {
    const d: StrategyDraft = {
      ...emptyDraft("w_sol1"),
      name: "Stocks",
      addressMode: "existing",
      percent: "10",
      basketId: "b_stocks",
      scheduleMode: "interval",
      every: "week",
      atUtc: "21:30",
      weekday: "5",
      minBatchUsd: "12",
      pricingPolicy: "TWENTY_FOUR_SEVEN_VERIFIED",
      stockPremium: "1.5",
      stockClosedMarket: "last_close",
      legacyLastClose: true,
      maxAssetsPerBuy: "3",
    };
    expect(payload(d)).toMatchInlineSnapshot(`
      {
        "allocation": {
          "basketId": "b_stocks",
          "mode": "basket",
        },
        "catchUpBps": 0,
        "dailyCapUsd": null,
        "depositChains": [],
        "destination": {
          "mode": "hold",
        },
        "dex": "auto",
        "enabled": false,
        "executionMode": "adaptive",
        "feeLevel": "economy",
        "feePolicy": "individual",
        "gasWaitHours": 0,
        "maxAssetsPerBuy": 3,
        "maxFeePct": 1,
        "maxLegFeePct": null,
        "maxPriceImpactBps": 300,
        "maxTradeUsd": null,
        "minBatchUsd": 12,
        "minDepositUsd": null,
        "minLiquidityUsd": null,
        "minTradeUsd": null,
        "name": "Stocks",
        "onClose": "ask",
        "percentBps": 1000,
        "pricingPolicy": "TWENTY_FOUR_SEVEN_VERIFIED",
        "retryMinutes": 30,
        "schedule": {
          "atUtc": "21:30",
          "every": "week",
          "mode": "interval",
          "weekday": 5,
        },
        "slippageBps": 100,
        "stockRules": {
          "closedMarket": "last_close",
          "maxLastClosePremiumPct": null,
          "maxPremiumPct": 1.5,
          "tradingHours": "any",
        },
        "triggerAssets": [
          "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
          "0xdac17f958d2ee523a2206206994597c13d831ec7",
        ],
        "unavailableFunds": "keep",
        "walletId": "w_sol1",
      }
    `);
  });

  it("saved strategies round-trip to the same configuration", () => {
    const ids = ["s_week", "s_mix", "s_daily", "s_sol", "s_fwd"];
    expect(Object.fromEntries(ids.map((id) => [id, payload(draftFromStrategy(mock(id)))]))).toMatchInlineSnapshot(`
      {
        "s_daily": {
          "allocation": {
            "basketId": "b_bsc",
            "mode": "basket",
          },
          "catchUpBps": 0,
          "dailyCapUsd": null,
          "depositChains": [],
          "destination": {
            "mode": "hold",
          },
          "dex": "auto",
          "enabled": true,
          "executionMode": "instant",
          "feeLevel": "economy",
          "feePolicy": "individual",
          "gasWaitHours": 0,
          "maxAssetsPerBuy": 2,
          "maxFeePct": 2,
          "maxLegFeePct": null,
          "maxPriceImpactBps": 300,
          "maxTradeUsd": null,
          "minBatchUsd": null,
          "minDepositUsd": null,
          "minLiquidityUsd": null,
          "minTradeUsd": null,
          "name": "Daily BNB DeFi",
          "onClose": "ask",
          "percentBps": 3000,
          "pricingPolicy": "STRICT_MARKET_HOURS",
          "retryMinutes": 30,
          "schedule": {
            "atUtc": "12:00",
            "every": "day",
            "mode": "interval",
            "weekday": 1,
          },
          "slippageBps": 150,
          "stockRules": {
            "closedMarket": "wait",
            "maxLastClosePremiumPct": null,
            "maxPremiumPct": 2,
            "tradingHours": "market_hours",
          },
          "triggerAssets": [
            "native",
          ],
          "unavailableFunds": "keep",
          "walletId": "w_bsc1",
        },
        "s_fwd": {
          "allocation": {
            "basketId": "b_blue",
            "mode": "basket",
          },
          "catchUpBps": 10000,
          "dailyCapUsd": null,
          "depositChains": [],
          "destination": {
            "address": "0x5aD3b8E1c72F94a06dB3e5C1f8A790d24B6c3E1f",
            "delivery": "forward",
            "mode": "forward",
          },
          "dex": "auto",
          "enabled": false,
          "executionMode": "instant",
          "feeLevel": "economy",
          "feePolicy": "individual",
          "gasWaitHours": 0,
          "maxAssetsPerBuy": 1,
          "maxFeePct": 2,
          "maxLegFeePct": null,
          "maxPriceImpactBps": 300,
          "maxTradeUsd": null,
          "minBatchUsd": null,
          "minDepositUsd": null,
          "minLiquidityUsd": null,
          "minTradeUsd": null,
          "name": "Forward blue chips to cold storage",
          "onClose": "ask",
          "percentBps": 1000,
          "pricingPolicy": "STRICT_MARKET_HOURS",
          "retryMinutes": 30,
          "schedule": {
            "mode": "per_deposit",
          },
          "slippageBps": 100,
          "stockRules": {
            "closedMarket": "wait",
            "maxLastClosePremiumPct": null,
            "maxPremiumPct": 2,
            "tradingHours": "market_hours",
          },
          "triggerAssets": [
            "*",
          ],
          "unavailableFunds": "keep",
          "walletId": "w_eth1",
        },
        "s_mix": {
          "allocation": {
            "basketId": "b_mix",
            "mode": "basket",
          },
          "catchUpBps": 3000,
          "dailyCapUsd": null,
          "depositChains": [],
          "destination": {
            "mode": "hold",
          },
          "dex": "auto",
          "enabled": true,
          "executionMode": "instant",
          "feeLevel": "economy",
          "feePolicy": "individual",
          "gasWaitHours": 0,
          "maxAssetsPerBuy": 2,
          "maxFeePct": 2,
          "maxLegFeePct": null,
          "maxPriceImpactBps": 300,
          "maxTradeUsd": null,
          "minBatchUsd": null,
          "minDepositUsd": null,
          "minLiquidityUsd": null,
          "minTradeUsd": null,
          "name": "Daily stocks and blue chips",
          "onClose": "ask",
          "percentBps": 1500,
          "pricingPolicy": "ANY_TIME_DEX",
          "retryMinutes": 30,
          "schedule": {
            "atUtc": "14:35",
            "every": "day",
            "mode": "interval",
            "weekday": 1,
          },
          "slippageBps": 100,
          "stockRules": {
            "closedMarket": "wait",
            "maxLastClosePremiumPct": null,
            "maxPremiumPct": 2,
            "tradingHours": "any",
          },
          "triggerAssets": [
            "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
            "0xdac17f958d2ee523a2206206994597c13d831ec7",
          ],
          "unavailableFunds": "keep",
          "walletId": "w_eth_mix",
        },
        "s_sol": {
          "allocation": {
            "basketId": "b_sol",
            "mode": "basket",
          },
          "catchUpBps": 10000,
          "dailyCapUsd": null,
          "depositChains": [],
          "destination": {
            "mode": "hold",
          },
          "dex": "jupiter",
          "enabled": true,
          "executionMode": "instant",
          "feeLevel": "economy",
          "feePolicy": "individual",
          "gasWaitHours": 0,
          "maxAssetsPerBuy": 3,
          "maxFeePct": 2,
          "maxLegFeePct": null,
          "maxPriceImpactBps": 300,
          "maxTradeUsd": null,
          "minBatchUsd": null,
          "minDepositUsd": null,
          "minLiquidityUsd": null,
          "minTradeUsd": null,
          "name": "Solana majors at $20",
          "onClose": "ask",
          "percentBps": 5000,
          "pricingPolicy": "STRICT_MARKET_HOURS",
          "retryMinutes": 30,
          "schedule": {
            "minBatchUsd": 20,
            "mode": "threshold",
          },
          "slippageBps": 100,
          "stockRules": {
            "closedMarket": "wait",
            "maxLastClosePremiumPct": null,
            "maxPremiumPct": 2,
            "tradingHours": "market_hours",
          },
          "triggerAssets": [
            "*",
            "native",
          ],
          "unavailableFunds": "keep",
          "walletId": "w_sol1",
        },
        "s_week": {
          "allocation": {
            "anchor": "2026-01-05T00:00:00.000Z",
            "basketIds": [
              "b_blue",
              "b_memes",
              "b_defi",
            ],
            "mode": "rotation",
            "period": "week",
          },
          "catchUpBps": 10000,
          "dailyCapUsd": 200,
          "depositChains": [],
          "destination": {
            "mode": "hold",
          },
          "dex": "uniswap-v3",
          "enabled": true,
          "executionMode": "instant",
          "feeLevel": "economy",
          "feePolicy": "individual",
          "gasWaitHours": 0,
          "maxAssetsPerBuy": 1,
          "maxFeePct": 2,
          "maxLegFeePct": null,
          "maxPriceImpactBps": 300,
          "maxTradeUsd": null,
          "minBatchUsd": 10,
          "minDepositUsd": null,
          "minLiquidityUsd": 1000000,
          "minTradeUsd": null,
          "name": "Weekly rotation from ETH and USDC",
          "onClose": "ask",
          "percentBps": 2500,
          "pricingPolicy": "STRICT_MARKET_HOURS",
          "retryMinutes": 30,
          "schedule": {
            "atUtc": "12:00",
            "every": "week",
            "mode": "interval",
            "weekday": 1,
          },
          "slippageBps": 100,
          "stockRules": {
            "closedMarket": "wait",
            "maxLastClosePremiumPct": null,
            "maxPremiumPct": 2,
            "tradingHours": "market_hours",
          },
          "triggerAssets": [
            "native",
            "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
          ],
          "unavailableFunds": "keep",
          "walletId": "w_eth1",
        },
      }
    `);
  });
});
