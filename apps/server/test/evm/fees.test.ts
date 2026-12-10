import { describe, expect, it } from "vitest";
import type { EvmClient } from "../../src/chains/evm/client.ts";
import {
  ECONOMY_TIP_FLOOR,
  TYPICAL_SWAP_GAS,
  eip1559Fees,
  feesFor,
  gasPriceLevels,
  loadFeeSnapshot,
  median,
  tipsFromHistory,
} from "../../src/chains/evm/fees.ts";

const GWEI = 1_000_000_000n;

describe("median", () => {
  it("returns the middle value regardless of order", () => {
    expect(median([5n, 1n, 3n])).toBe(3n);
    expect(median([9n])).toBe(9n);
    expect(median([4n, 1n, 3n, 2n])).toBe(3n); // upper middle for even counts
  });

  it("refuses an empty list", () => {
    expect(() => median([])).toThrow();
  });
});

describe("tipsFromHistory", () => {
  const rows = (p10: bigint, p50: bigint, p90: bigint, n = 10) => Array.from({ length: n }, () => [p10, p50, p90]);

  it("economy = p10 but never below the floor", () => {
    expect(tipsFromHistory(rows(180n, 0n, 0n)).economy).toBe(ECONOMY_TIP_FLOOR);
    expect(tipsFromHistory(rows(0n, 0n, 0n)).economy).toBe(ECONOMY_TIP_FLOOR);
    expect(tipsFromHistory(rows(3n * GWEI, 0n, 0n)).economy).toBe(3n * GWEI);
  });

  it("standard = p50, fast = p90 * 1.25", () => {
    const tips = tipsFromHistory(rows(0n, 50_000_000n, GWEI));
    expect(tips).toEqual({ economy: ECONOMY_TIP_FLOOR, standard: 50_000_000n, fast: 1_250_000_000n });
  });

  it("levels never invert: standard >= economy and fast >= standard", () => {
    // Odd history: p50 below the floor and p90 below p50.
    const tips = tipsFromHistory(rows(0n, 1n, 2n));
    expect(tips.standard).toBeGreaterThanOrEqual(tips.economy);
    expect(tips.fast).toBeGreaterThanOrEqual(tips.standard);
    expect(tips).toEqual({ economy: ECONOMY_TIP_FLOOR, standard: ECONOMY_TIP_FLOOR, fast: ECONOMY_TIP_FLOOR });
  });

  it("uses the median across blocks, so one outlier block does not move the tip", () => {
    const history = [...rows(0n, 40_000_000n, GWEI, 9), [0n, 900n * GWEI, 900n * GWEI]];
    expect(tipsFromHistory(history).standard).toBe(40_000_000n);
    expect(tipsFromHistory(history).fast).toBe(1_250_000_000n);
  });

  it("falls back to the floor when the node returns no reward rows", () => {
    expect(tipsFromHistory([])).toEqual({
      economy: ECONOMY_TIP_FLOOR,
      standard: ECONOMY_TIP_FLOOR,
      fast: ECONOMY_TIP_FLOOR,
    });
  });
});

describe("eip1559Fees", () => {
  it("maxFee = 2 * base fee + tip, effective price = base fee + tip", () => {
    expect(eip1559Fees(300_000_000n, 10_000_000n)).toEqual({
      type: "eip1559",
      maxFeePerGas: 610_000_000n,
      maxPriorityFeePerGas: 10_000_000n,
      effectiveGasPrice: 310_000_000n,
    });
  });
});

describe("gasPriceLevels (BSC)", () => {
  const MIN = 50_000_000n; // 0.05 gwei

  it("economy is the network minimum, standard the node price, fast is 1.5x standard", () => {
    expect(gasPriceLevels(70_000_000n, MIN)).toEqual({ economy: MIN, standard: 70_000_000n, fast: 105_000_000n });
  });

  it("never prices below the minimum even if the node reports less", () => {
    expect(gasPriceLevels(1_000_000n, MIN)).toEqual({ economy: MIN, standard: MIN, fast: 75_000_000n });
  });

  it("at the minimum all of economy and standard coincide", () => {
    const levels = gasPriceLevels(MIN, MIN);
    expect(levels.economy).toBe(levels.standard);
  });
});

describe("feesFor", () => {
  const eth = { model: "eip1559", baseFee: 300_000_000n, tips: { economy: 10_000_000n, standard: 50_000_000n, fast: 1_250_000_000n } } as const;
  const bsc = { model: "gas-price", prices: { economy: 50_000_000n, standard: 60_000_000n, fast: 90_000_000n } } as const;

  it("EIP-1559 snapshot: one fee set per level", () => {
    expect(feesFor(eth, "economy")).toMatchObject({ type: "eip1559", maxPriorityFeePerGas: 10_000_000n, maxFeePerGas: 610_000_000n });
    expect(feesFor(eth, "standard")).toMatchObject({ effectiveGasPrice: 350_000_000n });
    expect(feesFor(eth, "fast")).toMatchObject({ maxPriorityFeePerGas: 1_250_000_000n, effectiveGasPrice: 1_550_000_000n });
  });

  it("gas-price snapshot: legacy fees at the level's price", () => {
    expect(feesFor(bsc, "economy")).toEqual({ type: "legacy", gasPrice: 50_000_000n, effectiveGasPrice: 50_000_000n });
    expect(feesFor(bsc, "fast")).toEqual({ type: "legacy", gasPrice: 90_000_000n, effectiveGasPrice: 90_000_000n });
  });

  it("rejects an unknown level instead of silently using a default", () => {
    expect(() => feesFor(eth, "turbo" as never)).toThrow(/Unknown fee level/);
    expect(() => feesFor(bsc, "turbo" as never)).toThrow(/Unknown fee level/);
  });

  it("swap fee = typical gas * effective price (economy < standard < fast)", () => {
    const fee = (level: "economy" | "standard" | "fast") => TYPICAL_SWAP_GAS * feesFor(eth, level).effectiveGasPrice;
    expect(TYPICAL_SWAP_GAS).toBe(150_000n);
    expect(fee("economy")).toBe(150_000n * 310_000_000n);
    expect(fee("economy")).toBeLessThan(fee("standard"));
    expect(fee("standard")).toBeLessThan(fee("fast"));
  });
});

describe("loadFeeSnapshot", () => {
  const fake = (parts: { history?: unknown; gasPrice?: bigint }) =>
    ({
      getFeeHistory: async () => parts.history,
      getGasPrice: async () => parts.gasPrice ?? 0n,
    }) as unknown as EvmClient;

  it("EIP-1559: next block's base fee (last entry) and tips from the reward rows", async () => {
    const client = fake({
      history: {
        baseFeePerGas: [1n, 2n, 300_000_000n],
        reward: [
          [0n, 20_000_000n, GWEI],
          [0n, 30_000_000n, GWEI],
          [0n, 40_000_000n, GWEI],
        ],
      },
    });
    const snapshot = await loadFeeSnapshot(client, { type: "eip1559" });
    expect(snapshot).toEqual({
      model: "eip1559",
      baseFee: 300_000_000n,
      tips: { economy: ECONOMY_TIP_FLOOR, standard: 30_000_000n, fast: 1_250_000_000n },
    });
  });

  it("gas-price model: derives the levels from eth_gasPrice and the minimum", async () => {
    const snapshot = await loadFeeSnapshot(fake({ gasPrice: 60_000_000n }), { type: "gas-price", minGasPrice: 50_000_000n });
    expect(snapshot).toEqual({ model: "gas-price", prices: { economy: 50_000_000n, standard: 60_000_000n, fast: 90_000_000n } });
  });

  it("refuses to price from an empty fee history", async () => {
    await expect(loadFeeSnapshot(fake({ history: { baseFeePerGas: [], reward: undefined } }), { type: "eip1559" })).rejects.toThrow(
      /eth_feeHistory/,
    );
  });
});
