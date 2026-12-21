import { describe, expect, it } from "vitest";
import type { SwapQuote } from "../src/chains/types.ts";
import { checkQuote } from "../src/engine/buy-checks.ts";
import type { PriceService } from "../src/engine/prices.ts";
import type { TokenCatalog } from "../src/tokens/catalog.ts";

// An off-chain venue builds its own route and reports its own output and USD figures. When the pinned route has no quote, nothing
// on-chain anchors its minimum, so a spoofed answer (5% of the fair output, a matching minimum, impact 0) must meet our own prices.
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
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
    valueUsd: async (_chain: string, asset: string, amount: bigint) => {
      if (asset === USDC) return Number(amount) / 1e6;
      return tokenPrice === null ? null : (Number(amount) / 1e18) * tokenPrice;
    },
  }) as unknown as PriceService;

const run = (quote: SwapQuote, tokenPrice: number | null, over: { maxImpactBps?: number; venuesExcluded?: boolean } = {}) =>
  checkQuote(
    { prices: prices(tokenPrice), catalog: {} as TokenCatalog },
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
    expect(await run(quoteOf(undefined, lessFee), 1, { maxImpactBps: 50 })).toMatchObject({ ok: true });
    expect(await run(quoteOf(undefined, lessFee), 1, { maxImpactBps: 50, venuesExcluded: true })).toMatchObject({ ok: false, code: "independent_price" });
    expect(await run(quoteOf("kyberswap", lessFee), 1, { maxImpactBps: 50 })).toMatchObject({ ok: false, code: "independent_price" });
  });

  it("the pinned on-chain route is the best of every pool: without a price of ours it passes", async () => {
    expect(await run(quoteOf(undefined, fair), null)).toMatchObject({ ok: true });
  });
});
