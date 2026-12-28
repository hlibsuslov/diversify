import { describe, expect, it } from "vitest";
import type { Token } from "@diversify/shared";
import type { SwapQuote } from "../src/chains/types.ts";
import type { StrategyRow } from "../src/db/store.ts";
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

// Jupiter's order venue is a market maker's word too: for a stock no pool holds, neither a DEX price nor a pool stands behind it. Quotes of
// 2026-12-28 for such stocks lay up to 38% under the share before the session, and nights and weekends have no share price at all.
describe("a market maker's order is never the only price there is", () => {
  const MINT = "XsMaker1111111111111111111111111111111111111";
  const stock = {
    chain: "solana",
    address: MINT,
    symbol: "KMBx",
    decimals: 8,
    assetClass: "stock",
    stock: { provider: "xstocks", ticker: "KMB", isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null },
  } as unknown as Token;
  /** $100 for tokens worth `worthUsd` at $100 a share. */
  const order = (worthUsd: number, venue: string | null = "jupiter-order") =>
    ({
      dex: "jupiter",
      ...(venue ? { venue } : {}),
      assetIn: "usdc",
      assetOut: MINT,
      amountIn: 100_000_000n,
      expectedOut: BigInt(worthUsd) * 1_000_000n,
      minOut: BigInt(worthUsd) * 1_000_000n,
      priceImpactBps: 0,
      liquidityUsd: null,
    }) as unknown as SwapQuote;
  const strategy = (stockRules: Partial<StrategyRow["stockRules"]> = {}) =>
    ({
      pricingPolicy: "ANY_TIME_DEX",
      stockRules: { tradingHours: "any", maxPremiumPct: 2, closedMarket: "wait", maxLastClosePremiumPct: null, ...stockRules },
    }) as StrategyRow;
  /** The share is $100 now, or was at its last close, or neither is known. */
  const share = (known: "now" | "close" | "never") => ({
    stockReference: async (_c: string, _a: string, opts: { allowLastClose?: boolean } = {}) =>
      known === "now" || (known === "close" && opts.allowLastClose) ? { priceUsd: 100, unitsPerToken: 1, quote: null, others: [] } : null,
    referenceFailure: () => ({ code: "session_closed" as const, reason: "closed", untilMs: opensAt, check: "market_session" as const }),
  });
  let opensAt = 0;
  /** What the token is worth by our DEX price: one read lately, or only the last one we believed. */
  type Dex = { now?: number; last?: number };
  const buy = (quote: SwapQuote, known: "now" | "close" | "never", s: StrategyRow | null, dex: Dex = {}, usdIn: number | null = 100) =>
    checkQuote(
      {
        prices: {
          limitValueUsd: async (_c: string, asset: string, amount: bigint) =>
            asset === "usdc" ? Number(amount) / 1e6 : dex.now === undefined ? null : (Number(amount) / 1e8) * dex.now,
          lastValueUsd: async (_c: string, asset: string, amount: bigint) =>
            asset === "usdc" || dex.last === undefined ? null : (Number(amount) / 1e8) * dex.last,
          inConflict: () => false,
        } as unknown as PriceService,
        catalog: share(known) as unknown as TokenCatalog,
      },
      { chain: "solana", quote, usdIn, token: stock, strategy: s, maxImpactBps: 300, minLiquidityUsd: null },
    );

  it.each([50, 100])("with neither a DEX price nor a share price it is refused, whether it pays $%i or not", async (worth) => {
    expect(await buy(order(worth), "never", strategy())).toMatchObject({ ok: false, code: "independent_price", hold: { code: "independent_price" } });
    expect(await buy(order(worth), "close", strategy())).toMatchObject({ ok: false, code: "independent_price" });
    expect(await buy(order(worth), "never", null)).toMatchObject({ ok: false, code: "independent_price" });
  });

  it("a current share price vouches for it, as before", async () => {
    expect(await buy(order(99), "now", strategy())).toMatchObject({ ok: true, reference: { premiumPct: 1.01 } });
    expect(await buy(order(50), "now", strategy())).toMatchObject({ ok: false, code: "premium" });
  });

  it("where no premium limit asks for the share price, the impact limit is held against it", async () => {
    for (const s of [null, strategy({ maxPremiumPct: null }), strategy({ maxPremiumPct: null, maxLastClosePremiumPct: 5 })]) {
      expect(await buy(order(99), "now", s)).toMatchObject({ ok: true });
      expect(await buy(order(50), "now", s)).toMatchObject({ ok: false, code: "independent_price", limitHit: { kind: "own_price", measured: 50, limit: 3 } });
    }
  });

  it("the last close vouches for it only where the owner set a limit over it", async () => {
    const guarded = strategy({ maxLastClosePremiumPct: 5 });
    expect(await buy(order(96), "close", guarded)).toMatchObject({ ok: true });
    expect(await buy(order(50), "close", guarded)).toMatchObject({ ok: false, code: "premium" });
    expect(await buy(order(96), "never", guarded)).toMatchObject({ ok: false, code: "independent_price" });
    // The premium over it can't be told without the buy's worth: nothing was held against the close.
    expect(await buy(order(50), "close", guarded, {}, null)).toMatchObject({ ok: false, code: "independent_price" });
  });

  it("a DEX price read lately vouches for it; a pool's route needs none", async () => {
    expect(await buy(order(99), "never", strategy(), { now: 100 })).toMatchObject({ ok: true });
    expect(await buy(order(50), "never", strategy(), { now: 100 })).toMatchObject({ ok: false, code: "independent_price" });
    expect(await buy(order(99, null), "never", strategy())).toMatchObject({ ok: true });
  });

  it("an old DEX price can only keep it back, never vouch for it", async () => {
    expect(await buy(order(99), "never", strategy(), { last: 100 })).toMatchObject({ ok: false, code: "independent_price" });
    expect(await buy(order(50), "never", strategy(), { last: 100 })).toMatchObject({ ok: false, code: "independent_price" });
    // The share is $100 now; by an old DEX price of $200 the same half would look fair.
    expect(await buy(order(50), "now", null, { last: 200 })).toMatchObject({ ok: false, code: "independent_price", limitHit: { measured: 50 } });
  });

  it("the token is looked at again no later than the session opens", async () => {
    opensAt = Date.now() + 20 * 60_000;
    expect(await buy(order(99), "never", strategy())).toMatchObject({ ok: false, hold: { untilMs: opensAt } });
    // Farther off, the token's own growing wait (two hours at most) ends before it.
    opensAt = Date.now() + 40 * 3_600_000;
    expect(await buy(order(99), "never", strategy())).not.toHaveProperty("hold.untilMs");
  });
});
