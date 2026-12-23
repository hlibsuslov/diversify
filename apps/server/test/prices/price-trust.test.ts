import { describe, expect, it } from "vitest";
import {
  cleanCloses,
  executablePrices,
  independentPrice,
  judgePrice,
  knownSharesPerToken,
  type PoolPrice,
  poolWorthUsd,
  type PriceWitness,
  type StockInfo,
  type Token,
  type Tradability,
  type Witness,
  witnessesOf,
} from "@diversify/shared";

// Which DEX price is believed (ADR 0017). The numbers are real ones of 2026-12-23 unless a test says otherwise.

const NOW = Date.parse("2026-12-23T20:00:00Z");
const HOUR = 3_600_000;
/** A pool with `sideUsd` on each side at its own price. */
const pool = (priceUsd: number, sideUsd: number, over: Partial<PoolPrice> = {}): PoolPrice => ({
  id: `${priceUsd}:${sideUsd}`,
  url: null,
  priceUsd,
  tokenAmount: sideUsd / priceUsd,
  otherUsd: sideUsd,
  claimedUsd: 2 * sideUsd,
  trusted: true,
  volume24hUsd: 0,
  ...over,
});
const says = (source: PriceWitness, priceUsd: number, hoursAgo = 0, orUsd?: number): Witness => ({
  source,
  priceUsd,
  at: NOW - hoursAgo * HOUR,
  ...(orUsd !== undefined && { orUsd }),
});
const coin = (pools: PoolPrice[], ...witnesses: Witness[]) => judgePrice(pools, witnesses, { share: false, now: NOW });
const share = (pools: PoolPrice[], ...witnesses: Witness[]) => judgePrice(pools, witnesses, { share: true, now: NOW });

/** The TSLAB pool: 0.0000006449 TSLAB against 29,999 of a coin nobody knows. */
const DDD = pool(2_725_687.54, 0, { tokenAmount: 6.449e-7, otherUsd: 29_971.7, claimedUsd: 29_973.5, trusted: false });

describe("manipulated pools", () => {
  it("a pool against an unknown coin is no price by itself, whatever liquidity it claims", () => {
    expect(coin([DDD])).toMatchObject({ status: "unproven", priceUsd: null, seenUsd: 2_725_687.54 });
    expect(share([DDD], says("share", 393.15))).toMatchObject({ status: "unproven", priceUsd: null });
  });

  it("nor does it move the price of honest pools", () => {
    expect(share([DDD, pool(393.81, 418_000)], says("share", 393.15))).toMatchObject({ status: "confirmed", priceUsd: 393.81, by: ["share"] });
    expect(coin([DDD, pool(393.81, 418_000)])).toMatchObject({ status: "pool_only", priceUsd: 393.81 });
  });

  it.each([
    ["too high", 100],
    ["too low", 0.01],
  ])("a price %s is refused in a pool against a stablecoin too", (_, times) => {
    expect(coin([pool(2 * times, 20_000)], says("coingecko", 2))).toMatchObject({ status: "conflict", priceUsd: null, seenUsd: 2 * times });
    expect(coin([pool(2 * times, 20_000), pool(2.01, 3_000)], says("coingecko", 2))).toMatchObject({ status: "confirmed", priceUsd: 2.01 });
  });

  it("MUB: the deepest USDT pool, busy all day, was nine times under the share; the others are believed", () => {
    const metric = pool(84.24, 17_850, { volume24hUsd: 64_600 });
    expect(share([metric, pool(770.28, 12_500)], says("share", 767))).toMatchObject({ status: "confirmed", priceUsd: 770.28 });
    expect(share([metric], says("share", 767))).toMatchObject({ status: "conflict", priceUsd: null });
    // Quotes come out of that same pool: they don't vouch for it against the share.
    expect(share([metric], says("share", 767), says("executable", 84.3))).toMatchObject({ status: "conflict" });
  });

  it("without another source it takes real money on both sides, and the middle of it: a pool under half of the depth moves nothing", () => {
    expect(coin([pool(5, 400)])).toMatchObject({ status: "unproven", priceUsd: null });
    expect(coin([pool(5, 1_000)])).toMatchObject({ status: "pool_only", priceUsd: 5 });
    expect(coin([pool(5, 40_000), pool(500, 30_000)])).toMatchObject({ status: "pool_only", priceUsd: 5 });
    // One side is next to empty: the claim says $60k.
    expect(coin([pool(5, 0, { tokenAmount: 0.001, otherUsd: 30_000, claimedUsd: 60_000 })])).toMatchObject({ status: "unproven" });
  });

  it("a pool against an unknown coin counts once an independent source says the same", () => {
    const jpf = pool(1.02, 5_000, { trusted: false });
    expect(coin([jpf], says("defillama", 1))).toMatchObject({ status: "confirmed", priceUsd: 1.02, by: ["defillama"] });
  });

  it("is worth what it holds at the believed price, not at its own", () => {
    expect(poolWorthUsd(DDD, 393)).toBeLessThan(0.001);
    expect(poolWorthUsd(pool(393, 1_000, { claimedUsd: 5_000 }), 393)).toBe(2_000);
    expect(poolWorthUsd(pool(393, 1_000, { claimedUsd: 1_500 }), 393)).toBe(1_500);
    expect(poolWorthUsd(pool(1, 1, { tokenAmount: null, otherUsd: null, claimedUsd: 700 }), 1)).toBe(700);
  });
});

describe("sources that contradict each other", () => {
  it("GALA on Solana: seven pools agree, and so do CoinGecko and DefiLlama, on another contract's price: no price", () => {
    const pools = [pool(3.86e-8, 900), pool(3.9e-8, 700)];
    expect(coin(pools, says("coingecko", 0.000815), says("defillama", 0.000815))).toMatchObject({ status: "conflict", priceUsd: null, seenUsd: 3.86e-8 });
  });

  it("DefiLlama alone doesn't overrule a busy market at one price (OPENAI); a quiet or a small one it does (GANG)", () => {
    const busy = [pool(1853.55, 90_800, { volume24hUsd: 280_000 }), pool(1814.64, 71_500, { volume24hUsd: 105_000 })];
    expect(coin(busy, says("defillama", 1228.97))).toMatchObject({ status: "pool_only", priceUsd: 1853.55, by: [] });
    expect(coin([pool(0.02198, 72_600, { volume24hUsd: 571 })], says("defillama", 0.00049))).toMatchObject({ status: "conflict" });
    expect(coin([pool(5, 2_000, { volume24hUsd: 90_000 })], says("defillama", 1))).toMatchObject({ status: "conflict" });
    // Two prices are no market, and CoinGecko's price of the contract is not overruled.
    expect(coin([...busy, pool(1, 80_000)], says("defillama", 1228.97))).toMatchObject({ status: "conflict" });
    expect(coin(busy, says("coingecko", 1228.97))).toMatchObject({ status: "conflict" });
  });

  it("where they disagree among themselves the share's price goes first", () => {
    const pools = [pool(84, 20_000), pool(770, 10_000)];
    expect(share(pools, says("defillama", 84), says("share", 767))).toMatchObject({ status: "confirmed", priceUsd: 770, by: ["share"] });
  });
});

describe("normal markets", () => {
  it.each([0.1, 0.5, 1.8, 12])("a move of %s times that every source sees passes at once: nothing is compared with the past", (times) => {
    expect(coin([pool(2 * times, 5_000)], says("coingecko", 2 * times * 1.03))).toMatchObject({ status: "confirmed", priceUsd: 2 * times });
  });

  it("a crash the slower source hasn't seen yet passes within what such a time can bring, a coin's more than a share's", () => {
    const fell = pool(1.4, 5_000);
    expect(coin([fell], says("coingecko", 2))).toMatchObject({ status: "conflict" });
    expect(coin([fell], says("coingecko", 2, 3))).toMatchObject({ status: "confirmed" });
    expect(share([fell], says("share", 2, 3))).toMatchObject({ status: "conflict" });
    // However old: not more than twice.
    expect(coin([pool(0.9, 5_000)], says("coingecko", 2, 23))).toMatchObject({ status: "conflict" });
  });

  it("an off-hours premium and a last close from before a long weekend are no reason to doubt", () => {
    expect(share([pool(420, 5_000)], says("share", 393, 90))).toMatchObject({ status: "confirmed", priceUsd: 420 });
  });

  it("a source older than it may be says nothing: the pools stand on their own", () => {
    expect(coin([pool(9, 5_000)], says("coingecko", 2, 25))).toMatchObject({ status: "pool_only", priceUsd: 9 });
    expect(coin([pool(9, 100)], says("coingecko", 2, 25))).toMatchObject({ status: "unproven" });
  });
});

// ---------- tokenized assets ----------

const stock = (over: Partial<StockInfo>): StockInfo =>
  ({ provider: "bstocks", ticker: "T", multiplier: 1, halted: false, referencePriceUsd: null, referenceAt: null, ...over }) as StockInfo;
const token = (over: Partial<Token>): Token =>
  ({ chain: "bsc", address: "0x1", symbol: "T", decimals: 18, assetClass: "stock", stock: stock({}), quote: null, market: null, ...over }) as Token;
const quote = (source: "xstocks" | "coingecko" | "defillama", priceUsd: number, at = NOW) =>
  ({
    priceUsd,
    marketCapUsd: null,
    volume24hUsd: null,
    change24hPct: null,
    scope: source === "defillama" ? "token" : "asset",
    source,
    asOf: new Date(at).toISOString(),
  }) as Token["quote"];

describe("shares per token", () => {
  it.each([
    ["one share (TSLAB)", 1, 393.15, 393.8],
    ["eight after a split (SNDKB)", 8, 86.88, 695.62],
    ["reinvested dividends (EWYB)", 1.1019, 127.1, 140.2],
    ["about half (AZNx)", 0.5111, 176.89, 89.69],
    ["a tenth", 0.1, 50, 5.02],
  ])("%s: the pool is held to the share's price times the count", (_, multiplier, sharePrice, tokenPrice) => {
    const witnesses = witnessesOf(token({ stock: stock({ multiplier }), quote: quote("xstocks", sharePrice) }));
    expect(share([pool(tokenPrice, 5_000)], ...witnesses)).toMatchObject({ status: "confirmed", priceUsd: tokenPrice, by: ["share"] });
    if (multiplier > 1.3 || multiplier < 0.7) expect(share([pool(sharePrice, 5_000)], ...witnesses)).toMatchObject({ status: "conflict" });
  });

  it("an unread count is unknown, not one: the share's price then judges and values nothing", () => {
    const nflx = token({ chain: "solana", stock: stock({ provider: "xstocks", multiplier: null }), quote: quote("xstocks", 64.6) });
    expect(knownSharesPerToken(nflx)).toBeNull();
    expect(witnessesOf(nflx)).toEqual([]);
    expect(knownSharesPerToken(token({ chain: "ethereum", stock: stock({ provider: "ondo", multiplier: null }) }))).toBeNull();
    // EVM xStocks fold the count into balances.
    expect(knownSharesPerToken(token({ chain: "ethereum", stock: stock({ provider: "xstocks", multiplier: 10 }) }))).toBe(1);
  });

  it("DefiLlama prices such a token now per token, now per share: both agree with the pool, and neither values a holding", () => {
    const t = token({ stock: stock({ multiplier: 8 }) });
    for (const priceUsd of [86.88, 695]) {
      const witnesses = witnessesOf(t, { llama: { priceUsd, at: NOW } });
      expect(share([pool(695.62, 5_000)], ...witnesses)).toMatchObject({ status: "confirmed" });
      expect(independentPrice(t, witnesses, NOW)).toBeNull();
    }
  });
});

const sizes = (over: Record<string, unknown>[]): Tradability =>
  ({
    chain: "bsc",
    token: "0x1",
    symbol: "T",
    quoteAsset: "0x2",
    checkedAt: new Date(NOW).toISOString(),
    maxTradableUsd: 10,
    status: "TRADABLE",
    sizes: over.map((s) => ({
      usd: 10,
      amountIn: "10000000",
      status: "TRADABLE",
      reason: null,
      alternatives: [],
      roundTripCostPct: 0.6,
      referenceDeviationPct: null,
      ...s,
    })),
  }) as unknown as Tradability;
const side = (amountOut: string) => ({ source: "uniswap-v3", router: null, executable: true, amountOut, priceImpactBps: 1, error: null });

describe("executable quotes", () => {
  it("give a buy price and a sale price per token, by its decimals", () => {
    const t = sizes([{ buy: side("25400000000000000"), sell: side("9940000") }]);
    const p = executablePrices(t, 18)!;
    expect(p.buyUsd).toBeCloseTo(393.7, 1);
    expect(p.sellUsd).toBeCloseTo(391.34, 1);
    expect(executablePrices(sizes([{ buy: side("2540000"), sell: side("9940000") }]), 8)!.buyUsd).toBeCloseTo(393.7, 1);
  });

  it("a token that can't be sold back has no sale price, and its quotes vouch for nothing", () => {
    const t = sizes([{ status: "NO_SELL_ROUTE", buy: side("25400000000000000"), sell: null, roundTripCostPct: null }]);
    expect(executablePrices(t, 18)).toMatchObject({ sellUsd: null });
    expect(witnessesOf(token({ stock: null, assetClass: "crypto" }), { tradability: t })).toEqual([]);
    expect(executablePrices(null, 18)).toBeNull();
  });
});

describe("a value without a believed pool", () => {
  const tsla = token({ quote: quote("xstocks", 393.15) });
  it("comes from the best independent source, while they agree", () => {
    expect(independentPrice(tsla, witnessesOf(tsla), NOW)).toMatchObject({ usd: 393.15, source: "share" });
    const tenShares = token({ stock: stock({ multiplier: 10 }), quote: quote("xstocks", 64.6) });
    expect(independentPrice(tenShares, witnessesOf(tenShares), NOW)?.usd).toBeCloseTo(646);
    expect(independentPrice(tsla, [...witnessesOf(tsla), says("defillama", 40)], NOW)).toBeNull();
  });

  it("is none in a conflict, and none for a price too old unless the last resort is asked for", () => {
    const market = { priceCheck: { status: "conflict", by: [], seenUsd: 1 } } as unknown as Token["market"];
    expect(independentPrice({ ...tsla, market }, witnessesOf(tsla), NOW)).toBeNull();
    const old = token({ assetClass: "crypto", stock: null, quote: quote("coingecko", 2, NOW - 30 * HOUR) });
    expect(independentPrice(old, witnessesOf(old), NOW)).toBeNull();
    expect(independentPrice(old, witnessesOf(old), NOW, { anyAge: true })).toMatchObject({ usd: 2 });
  });
});

describe("daily closes", () => {
  const closes = (...prices: number[]) => prices.map((priceUsd, i) => ({ day: `2026-12-${10 + i}`, priceUsd }));
  const values = (list: { priceUsd: number }[]) => list.map((c) => c.priceUsd);

  it("a day apart from both its neighbours is dropped, a move that stays is kept", () => {
    expect(values(cleanCloses(closes(393, 2_725_687, 392), 1, 393))).toEqual([393, 392]);
    expect(values(cleanCloses(closes(393, 3, 392), 1, 393))).toEqual([393, 392]);
    expect(values(cleanCloses(closes(10, 40, 42), null, 42))).toEqual([10, 40, 42]);
    expect(values(cleanCloses(closes(10, 14, 10), null, 10))).toEqual([10, 14, 10]);
  });

  it("days priced per share become per token, over a split too", () => {
    expect(values(cleanCloses(closes(86, 87, 88), 8, 700))).toEqual([688, 696, 704]);
    expect(values(cleanCloses(closes(690, 87, 700), 8, 700))).toEqual([690, 696, 700]);
    expect(values(cleanCloses(closes(690, 695, 700), 8, 700))).toEqual([690, 695, 700]);
    // Without a price believed now the unit can't be told.
    expect(values(cleanCloses(closes(86, 87), 8, null))).toEqual([86, 87]);
  });
});
