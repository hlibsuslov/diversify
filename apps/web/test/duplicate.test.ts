/**
 * Duplicate: the copy of a basket or a strategy carries every setting of the original. The fixtures set every field away from its
 * default and the tests walk the shared schema's keys, so a setting added later fails here until the copy carries it.
 */
import { describe, expect, it } from "vitest";
import { BasketInput, BasketItem, StrategyInput, type Basket, type Strategy } from "@diversify/shared";
import { basketPayload } from "../src/features/baskets/basket-form.ts";
import { copyBasketForm } from "../src/features/baskets/duplicate.ts";
import { copyStrategyDraft } from "../src/features/strategies/duplicate.ts";
import { buildInput } from "../src/features/strategies/strategy-draft.ts";
import { buildStrategies } from "../src/dev/mock-data.ts";
import { copyName } from "../src/lib/copy-name.ts";

const EVM = "0x5ad3b8e1c72f94a06db3e5c1f8a790d24b6c3e1f";
const SOL = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";

/** Every setting away from its default. */
const settings: StrategyInput = {
  name: "Weekly",
  enabled: true,
  walletId: "w_shared",
  triggerAssets: [USDC],
  percentBps: 2500,
  allocation: { mode: "rotation", period: "month", basketIds: ["b_a", "b_b"], anchor: "2026-03-02T00:00:00.000Z" },
  rebalance: "drift",
  catchUpBps: 3000,
  maxAssetsPerBuy: 4,
  executionMode: "instant",
  schedule: { mode: "interval", every: "week", atUtc: "08:30", weekday: 4 },
  minBatchUsd: 15,
  maxFeePct: 4,
  retryMinutes: 90,
  gasWaitHours: 12,
  feePolicy: "hybrid",
  maxLegFeePct: 9,
  feeLevel: "fast",
  minDepositUsd: 5,
  minTradeUsd: 6,
  maxTradeUsd: 700,
  dailyCapUsd: 900,
  slippageBps: 75,
  maxPriceImpactBps: 450,
  minLiquidityUsd: 25_000,
  unavailableFunds: "redistribute",
  onClose: "return_primary",
  stockRules: { tradingHours: "any", maxPremiumPct: 3, closedMarket: "last_close", maxLastClosePremiumPct: null },
  pricingPolicy: "TWENTY_FOUR_SEVEN_VERIFIED",
  dex: "uniswap-v3",
  depositChains: ["bsc"],
  destination: { mode: "forward", address: EVM, delivery: "direct_or_defer", family: { solana: SOL } },
};

/** What a copy is allowed to change, with the value it gets. Anything else must equal the original. */
const CHANGED = {
  name: "Weekly copy",
  enabled: false,
  walletId: "new-address",
  // Its own address: everything sent there is the strategy's.
  percentBps: 10_000,
} as const;
/** The older form of catchUpBps, which the panel no longer sends. */
const NOT_SENT = ["rebalance"];

const families = [
  { family: "evm" as const, chains: ["ethereum" as const], own: true },
  { family: "solana" as const, chains: ["solana" as const], own: false },
];

const original = (patch: Partial<StrategyInput> = {}): Strategy => {
  const base = buildStrategies()[0]!;
  return { ...base, ...settings, ...patch, chain: "ethereum", state: { ...base.state, potUsd: 120 } } as Strategy;
};

describe("duplicating a strategy", () => {
  it("the fixture sets every setting away from its default", () => {
    const defaults = StrategyInput.parse({ name: "x", walletId: "w", percentBps: 1, allocation: { mode: "basket", basketId: "b" } }) as Record<string, unknown>;
    for (const key of Object.keys(StrategyInput.shape)) {
      expect(settings, key).toHaveProperty(key);
      expect((settings as Record<string, unknown>)[key], key).not.toEqual(defaults[key]);
    }
  });

  it("sends the original's settings, field by field", () => {
    const { input, errors } = buildInput(copyStrategyDraft(original(), "Weekly copy"), families);
    expect(errors).toEqual({});
    const sent = input as Record<string, unknown>;
    for (const key of Object.keys(StrategyInput.shape)) {
      if (NOT_SENT.includes(key)) continue;
      expect(sent[key], key).toEqual(key in CHANGED ? CHANGED[key as keyof typeof CHANGED] : (settings as Record<string, unknown>)[key]);
    }
  });

  it("keeps the chain's coin among what pays, which only a strategy without other deposit chains can have", () => {
    const { input } = buildInput(copyStrategyDraft(original({ triggerAssets: ["native", USDC], depositChains: [] }), "c"), families);
    expect(input?.triggerAssets).toEqual(["native", USDC]);
  });

  it("keeps a limit on the last close, the one setting only another pricing policy has", () => {
    const stockRules = { tradingHours: "any" as const, maxPremiumPct: 3, closedMarket: "wait" as const, maxLastClosePremiumPct: 7 };
    const { input } = buildInput(copyStrategyDraft(original({ pricingPolicy: "ANY_TIME_DEX", stockRules }), "c"), families);
    expect(input?.stockRules).toEqual(stockRules);
  });

  it("writes the forward address as the address book keeps it, however the original spelled it", () => {
    const destination = { mode: "forward" as const, address: "0x5aD3b8E1c72F94a06dB3e5C1f8A790d24B6c3E1f", delivery: "forward" as const };
    expect(copyStrategyDraft(original({ destination }), "c").forwardTo).toBe(EVM);
  });

  it("starts switched off, on a new address of its own chain, with moves between chains off and nothing of the original's money", () => {
    const d = copyStrategyDraft({ ...original(), laneTransfers: true }, "c");
    expect(d).toMatchObject({ enabled: false, addressMode: "new", newChain: "ethereum", walletId: "", laneTransfers: false });
    expect(JSON.stringify(d)).not.toMatch(/potUsd|state|lifecycle|closedAt|createdAt/);
  });
});

describe("duplicating a basket", () => {
  const basket: Basket = {
    id: "b_1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-02-01T00:00:00.000Z",
    name: "Parity",
    chain: "solana",
    description: "Two of a kind",
    sector: "Stocks",
    items: [
      { token: SOL, weightBps: 6000, alternatives: ["So11111111111111111111111111111111111111112"] },
      { token: EVM, weightBps: 4000, chain: "bsc" },
    ],
  };

  it("sends the original's fields, field by field", () => {
    const sent = basketPayload(copyBasketForm(basket, "Parity copy")) as Record<string, unknown>;
    for (const key of Object.keys(BasketInput.shape)) expect(sent[key], key).toEqual(key === "name" ? "Parity copy" : basket[key as keyof Basket]);
  });

  it("the fixture covers every field of a row", () => {
    for (const key of Object.keys(BasketItem.shape))
      expect(
        basket.items.some((i) => key in i),
        key,
      ).toBe(true);
  });
});

describe("the copy's name", () => {
  const suffix = (n: number) => (n === 1 ? " copy" : ` copy ${n}`);
  it("adds a suffix that no other has", () => {
    expect(copyName("Parity", ["Parity"], suffix, 60)).toBe("Parity copy");
    expect(copyName("Parity", ["Parity", "parity COPY", "Parity copy 2"], suffix, 60)).toBe("Parity copy 3");
  });
  it("stays within the longest name allowed", () => {
    expect(copyName("x".repeat(60), [], suffix, 60)).toBe(`${"x".repeat(55)} copy`);
  });
});
