import { describe, expect, it } from "vitest";
import {
  candidatePaths,
  encodeV3Path,
  feeCombinations,
  feeLabel,
  minOutFor,
  priceImpactBps,
  referenceAmount,
  toAddress,
} from "../../src/chains/evm/math.ts";

const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f";

describe("encodeV3Path", () => {
  it("packs token | fee(3 bytes) | token", () => {
    expect(encodeV3Path([WETH, USDC], [3000])).toBe(`0x${WETH.slice(2)}000bb8${USDC.slice(2)}`);
  });

  it("packs a two-hop path with different fees", () => {
    expect(encodeV3Path([USDC, WETH, DAI], [500, 10000])).toBe(
      `0x${USDC.slice(2)}0001f4${WETH.slice(2)}002710${DAI.slice(2)}`,
    );
  });

  it("accepts checksummed input and lowercases it", () => {
    expect(encodeV3Path(["0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", USDC], [100])).toBe(
      `0x${WETH.slice(2)}000064${USDC.slice(2)}`,
    );
  });

  it("rejects a fee count that does not match the hops", () => {
    expect(() => encodeV3Path([WETH, USDC], [])).toThrow();
    expect(() => encodeV3Path([WETH, USDC, DAI], [500])).toThrow();
    expect(() => encodeV3Path([WETH], [])).toThrow();
  });

  it("rejects invalid fees and addresses", () => {
    expect(() => encodeV3Path([WETH, USDC], [0])).toThrow();
    expect(() => encodeV3Path([WETH, USDC], [0x1000000])).toThrow();
    expect(() => encodeV3Path([WETH, "0x1234"], [500])).toThrow();
  });
});

describe("minOutFor", () => {
  it("applies slippage in basis points, rounding down", () => {
    expect(minOutFor(10_000n, 50)).toBe(9_950n);
    expect(minOutFor(1_000_000_000_000_000_000n, 100)).toBe(990_000_000_000_000_000n);
    expect(minOutFor(999n, 1)).toBe(998n);
  });

  it("zero slippage keeps the full amount", () => {
    expect(minOutFor(12345n, 0)).toBe(12345n);
  });

  it("rejects slippage outside [0, 9999] or non-integers", () => {
    expect(() => minOutFor(1n, -1)).toThrow();
    expect(() => minOutFor(1n, 10_000)).toThrow();
    expect(() => minOutFor(1n, 0.5)).toThrow();
  });
});

describe("price impact", () => {
  it("reference amount is amountIn / 1000 with a floor of 1", () => {
    expect(referenceAmount(1_000_000n)).toBe(1_000n);
    expect(referenceAmount(999n)).toBe(1n);
    expect(referenceAmount(1n)).toBe(1n);
  });

  it("is zero when the large trade gets the same price as the small one", () => {
    expect(priceImpactBps(1_000_000n, 2_000_000n, 1_000n, 2_000n)).toBe(0);
  });

  it("computes 1 - (out/in)/(refOut/refIn) in bps", () => {
    // 1000 in -> 990 out versus a 1:1 baseline = 1% = 100 bps.
    expect(priceImpactBps(1000n, 990n, 1n, 1n)).toBe(100);
    // 50% worse than baseline.
    expect(priceImpactBps(1_000_000n, 1_000_000n, 1_000n, 2_000n)).toBe(5000);
  });

  it("never goes negative when the big trade got a better price", () => {
    expect(priceImpactBps(1000n, 1100n, 1n, 1n)).toBe(0);
  });

  it("works on values beyond 2^53", () => {
    const e18 = 10n ** 18n;
    const out = 1_980n * 10n ** 15n; // 1.98 out for 1 in: 1% below a 2.0 baseline
    expect(priceImpactBps(1000n * e18, 1000n * out, e18, 2n * e18)).toBe(100);
  });

  it("returns null when the baseline is unusable", () => {
    expect(priceImpactBps(1000n, 990n, 1n, 0n)).toBeNull();
    expect(priceImpactBps(0n, 0n, 1n, 1n)).toBeNull();
  });
});

describe("route helpers", () => {
  it("feeLabel renders tiers as percentages", () => {
    expect(feeLabel(100)).toBe("0.01%");
    expect(feeLabel(500)).toBe("0.05%");
    expect(feeLabel(2500)).toBe("0.25%");
    expect(feeLabel(3000)).toBe("0.3%");
    expect(feeLabel(10000)).toBe("1%");
  });

  it("feeCombinations is the cartesian product of per-hop fees", () => {
    expect(feeCombinations([[500, 3000], [100]])).toEqual([[500, 100], [3000, 100]]);
    expect(feeCombinations([[500], [100, 2500]])).toEqual([[500, 100], [500, 2500]]);
    expect(feeCombinations([[500]])).toEqual([[500]]);
  });

  it("candidatePaths: direct plus one hop per intermediate that is not an end", () => {
    expect(candidatePaths(DAI, "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82", [WETH, USDC])).toEqual([
      [DAI, "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82"],
      [DAI, WETH, "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82"],
      [DAI, USDC, "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82"],
    ]);
  });

  it("candidatePaths skips intermediates equal to either end and duplicates", () => {
    expect(candidatePaths(WETH, DAI, [WETH, USDC, USDC])).toEqual([
      [WETH, DAI],
      [WETH, USDC, DAI],
    ]);
    expect(candidatePaths(DAI, USDC, [WETH, USDC])).toEqual([
      [DAI, USDC],
      [DAI, WETH, USDC],
    ]);
  });
});

describe("toAddress", () => {
  it("lowercases valid addresses", () => {
    expect(toAddress("0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2")).toBe(WETH);
  });

  it("rejects a mixed-case address with a wrong checksum", () => {
    expect(() => toAddress("0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756CC2")).toThrow();
  });

  it("rejects junk", () => {
    expect(() => toAddress("native")).toThrow();
    expect(() => toAddress("0x123")).toThrow();
    expect(() => toAddress("")).toThrow();
  });
});
