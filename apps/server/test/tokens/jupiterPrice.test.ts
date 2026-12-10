import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchJupiterPrices } from "../../src/tokens/providers/jupiterPrice.ts";
import { errorCollector, json, mockFetch, requestedUrls } from "./mockFetch.ts";

afterEach(() => vi.unstubAllGlobals());

const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const UNKNOWN = "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E";
const FAST = { minIntervalMs: 0 };
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const mint = (i: number) => `${"1".repeat(30)}${B58[Math.floor(i / 58)]}${B58[i % 58]}`;

describe("fetchJupiterPrices", () => {
  it("maps Price API v3 entries and omits mints without a price", async () => {
    const fetchMock = mockFetch(() =>
      json({
        [SOL]: { createdAt: "2024-06-05T08:55:25.527Z", liquidity: 710182871.3, usdPrice: 61.95, blockId: 1, decimals: 9, priceChange24h: 3.24 },
        [USDC]: { usdPrice: 0.99996, decimals: 6 },
        [UNKNOWN]: null,
      }),
    );
    const prices = await fetchJupiterPrices([SOL, USDC, UNKNOWN, SOL, "not-a-mint"], FAST);

    expect(requestedUrls(fetchMock)).toEqual([`https://api.jup.ag/price/v3?ids=${SOL},${USDC},${UNKNOWN}`]);
    expect(prices.get(SOL)).toEqual({ priceUsd: 61.95, liquidityUsd: 710182871.3, priceChange24hPct: 3.24, decimals: 9 });
    expect(prices.get(USDC)).toEqual({ priceUsd: 0.99996, liquidityUsd: null, priceChange24hPct: null, decimals: 6 });
    expect(prices.has(UNKNOWN)).toBe(false);
  });

  it("splits into batches of 50", async () => {
    const mints = Array.from({ length: 120 }, (_, i) => mint(i));
    const fetchMock = mockFetch(() => json({}));
    await fetchJupiterPrices(mints, FAST);
    const sizes = requestedUrls(fetchMock).map((u) => u.split("ids=")[1]!.split(",").length);
    expect(sizes).toEqual([50, 50, 20]);
  });

  it("stops on 429 and reports it; other failures never throw", async () => {
    const mints = Array.from({ length: 60 }, (_, i) => mint(i));
    const fetchMock = mockFetch(() => json({}, 429));
    const { errors, onError } = errorCollector();
    expect((await fetchJupiterPrices(mints, { ...FAST, onError })).size).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(errors).toEqual(["jupiter-price: HTTP 429"]);

    mockFetch(() => {
      throw new DOMException("timeout", "TimeoutError");
    });
    await fetchJupiterPrices([SOL], { ...FAST, onError, timeoutMs: 50 });
    expect(errors[1]).toBe("jupiter-price: timed out after 50 ms");
  });
});
