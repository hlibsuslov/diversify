import { describe, expect, it } from "vitest";
import type { SwapQuote } from "../src/chains/types.ts";
import { checkQuote } from "../src/engine/buy-checks.ts";
import { PriceService } from "../src/engine/prices.ts";
import type { TokenCatalog } from "../src/tokens/catalog.ts";

// An off-chain venue builds its own route and reports its own output and USD figures. When the pinned route has no quote, nothing
// on-chain anchors its minimum, so a spoofed answer (5% of the fair output, a matching minimum, impact 0) must meet our own prices.
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const USDC_LOWER = USDC.toLowerCase();
const TOKEN = "0x1111111111111111111111111111111111111111";

const quoteOf = (venue: string | undefined, expectedOut: bigint): SwapQuote =>
  ({
    dex: "uniswap-v3",
    ...(venue ? { venue } : {}),
    assetIn: USDC,
    assetOut: TOKEN,
    amountIn: 100_000_000n,
    expectedOut,
    minOut: (expectedOut * 99n) / 100n,
    priceImpactBps: 0,
    liquidityUsd: null,
  }) as unknown as SwapQuote;

/** $1 per USDC unit of 6 decimals; the token is worth $1 per 1e18. Null: no price for the token. */
const prices = (tokenPrice: number | null) =>
  ({
    limitValueUsd: async (_chain: string, asset: string, amount: bigint) => {
      if (asset === USDC) return Number(amount) / 1e6;
      return tokenPrice === null ? null : (Number(amount) / 1e18) * tokenPrice;
    },
    inConflict: () => false,
  }) as unknown as PriceService;

const run = (quote: SwapQuote, tokenPrice: number | null, over: { maxImpactBps?: number; venuesExcluded?: boolean } = {}, service = prices(tokenPrice)) =>
  checkQuote(
    { prices: service, catalog: {} as TokenCatalog },
    { chain: "ethereum", quote, usdIn: 100, token: null, strategy: null, maxImpactBps: 300, minLiquidityUsd: null, ...over },
  );

describe("an off-chain venue's quote is checked against our own prices", () => {
  const fair = 100n * 10n ** 18n;

  it.each(["kyberswap", "uniswap-api"])("%s paying 5% of the fair output is refused", async (venue) => {
    expect(await run(quoteOf(venue, fair / 20n), 1)).toMatchObject({ ok: false, code: "independent_price" });
  });

  it.each(["kyberswap", "uniswap-api"])("%s at a fair output passes", async (venue) => {
    expect(await run(quoteOf(venue, fair), 1)).toMatchObject({ ok: true });
  });

  it.each(["kyberswap", "uniswap-api"])("%s with no price of ours is refused, never passed as fine", async (venue) => {
    expect(await run(quoteOf(venue, fair), null)).toMatchObject({ ok: false, code: "independent_price" });
  });

  it("an on-chain route that pays half is refused too: a stale pool reads no impact against itself", async () => {
    expect(await run(quoteOf(undefined, fair / 2n), 1)).toMatchObject({ ok: false, code: "independent_price", limitHit: { kind: "own_price", measured: 50 } });
    expect(await run(quoteOf(undefined, fair), 1)).toMatchObject({ ok: true });
  });

  it("a pool's own 1% fee is not a wrong price under a tight impact limit, unless venues were left out", async () => {
    const lessFee = (fair * 99n) / 100n;
    const pool = (out: bigint, routeFeeBps: number) => ({ ...quoteOf(undefined, out), routeFeeBps });
    expect(await run(pool((fair * 9_860n) / 10_000n, 100), 1, { maxImpactBps: 50 })).toMatchObject({ ok: true });
    // The same gap on a 0.05% pool is no fee: 0.5% impact + 0.05% + 1% of tolerance is less than 1.6%.
    expect(await run(pool((fair * 9_840n) / 10_000n, 5), 1, { maxImpactBps: 50 })).toMatchObject({ ok: false, limitHit: { kind: "own_price", limit: 1.55 } });
    expect(await run(quoteOf(undefined, lessFee), 1, { maxImpactBps: 50, venuesExcluded: true })).toMatchObject({ ok: false, code: "independent_price" });
    expect(await run(quoteOf("kyberswap", lessFee), 1, { maxImpactBps: 50 })).toMatchObject({ ok: false, code: "independent_price" });
  });

  it("a price of ours older than 15 minutes counts as none: it neither refuses a fair fill nor passes a bad one", async () => {
    const at = (ageMs: number) => {
      const market = { priceUsd: 1, updatedAt: new Date(Date.now() - ageMs).toISOString() };
      const catalog = {
        marketPrice: async () => market.priceUsd,
        marketReadAt: () => Date.parse(market.updatedAt),
        priceStatus: () => "confirmed",
        decimals: async (_c: string, a: string) => (a === USDC_LOWER ? 6 : 18),
      };
      return new PriceService(catalog as unknown as TokenCatalog);
    };
    const quote = { ...quoteOf(undefined, (fair * 10n) / 11n), assetIn: USDC_LOWER };
    expect(await run(quote, null, {}, at(30 * 86_400_000))).toMatchObject({ ok: true });
    expect(await run(quote, null, {}, at(60_000))).toMatchObject({ ok: false, code: "independent_price" });
    expect(await at(16 * 60_000).limitValueUsd("ethereum", TOKEN, fair)).toBeNull();
  });

  it("a price's age is that of the price used: a cached old one is never paired with a later reading", async () => {
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    let market = { priceUsd: 1, updatedAt: minutesAgo(40) };
    const catalog = {
      marketPrice: async () => market.priceUsd, // the refresh fails: the stored price answers
      marketReadAt: () => Date.parse(market.updatedAt),
      decimals: async () => 18,
    };
    const service = new PriceService(catalog as unknown as TokenCatalog);
    expect(await service.limitValueUsd("ethereum", TOKEN, fair)).toBeNull();
    market = { priceUsd: 2, updatedAt: minutesAgo(0) }; // another path refreshed the token a moment later
    expect(await service.limitValueUsd("ethereum", TOKEN, fair)).toBe(200);
  });

  it("Jupiter is still held to an old price of ours: nothing else vouches for its quote", async () => {
    const old = { limitValueUsd: async () => null, lastValueUsd: prices(1).limitValueUsd, inConflict: () => false } as unknown as PriceService;
    const jupiter = (out: bigint) => ({ ...quoteOf(undefined, out), dex: "jupiter" }) as SwapQuote;
    expect(await run(jupiter(fair / 2n), null, {}, old)).toMatchObject({ ok: false, code: "independent_price", limitHit: { limit: 3 } });
    expect(await run(jupiter(fair), null, {}, old)).toMatchObject({ ok: true });
    // An on-chain route has the comparison with every venue instead (executor.ts).
    expect(await run(quoteOf(undefined, fair / 2n), null, {}, old)).toMatchObject({ ok: true });
  });

  it("the pinned on-chain route is the best of every pool: without a price of ours it passes", async () => {
    expect(await run(quoteOf(undefined, fair), null)).toMatchObject({ ok: true });
  });
});
