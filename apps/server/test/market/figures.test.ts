import { describe, expect, it } from "vitest";
import { isStaleFigure, MARKET_STALE_MS, marketFigures, type MarketQuote, type Token, type TokenMarket } from "@diversify/shared";

const T0 = Date.parse("2026-12-19T18:00:00Z");
const at = (minutesAgo: number) => new Date(T0 - minutesAgo * 60_000).toISOString();

const dex = (over: Partial<TokenMarket> = {}): TokenMarket => ({
  priceUsd: 2,
  liquidityUsd: 500_000,
  volume24hUsd: 40_000,
  fdvUsd: 9_000_000,
  marketCapUsd: 5_000_000,
  priceChange24hPct: -1,
  pairCreatedAt: null,
  topPairUrl: null,
  updatedAt: at(5),
  ...over,
});

const quote = (over: Partial<MarketQuote> = {}): MarketQuote => ({
  priceUsd: 2.1,
  marketCapUsd: 800_000_000,
  volume24hUsd: 70_000_000,
  change24hPct: 3,
  scope: "asset",
  source: "coingecko",
  asOf: at(20),
  ...over,
});

type FigureToken = Parameters<typeof marketFigures>[0];
const token = (over: Partial<Token> = {}): FigureToken => ({
  chain: "bsc",
  address: "0x1111111111111111111111111111111111111111",
  assetClass: "crypto",
  stock: null,
  market: null,
  quote: null,
  marketCheckedAt: null,
  ...over,
});
const stock = (ticker: string) => ({
  provider: "xstocks" as const,
  ticker,
  isin: null,
  halted: false,
  multiplier: 1,
  referencePriceUsd: null,
  referenceAt: null,
});

describe("market figures of a token", () => {
  it("crypto with both sources: the fresher price and its change; volume from the chain's DEX pairs; market cap of the asset", () => {
    const f = marketFigures(token({ market: dex(), quote: quote() }));
    expect(f.price).toMatchObject({ value: 2, state: "value", source: "dexscreener", scope: "token", asOf: at(5) });
    expect(f.change).toMatchObject({ value: -1, source: "dexscreener" });
    expect(f.volume).toMatchObject({ value: 40_000, source: "dexscreener", venue: "dex" });
    expect(f.marketCap).toMatchObject({ value: 800_000_000, source: "coingecko", scope: "asset" });
    expect(f.fdvUsd).toBe(9_000_000);
  });

  it("a newer CoinGecko quote wins the price and brings its own change", () => {
    const f = marketFigures(token({ market: dex({ updatedAt: at(300) }), quote: quote({ asOf: at(10) }) }));
    expect(f.price).toMatchObject({ value: 2.1, source: "coingecko", scope: "asset" });
    expect(f.change).toMatchObject({ value: 3, source: "coingecko" });
  });

  it("the change comes from the price's source; the other source's only when about as recent", () => {
    const old = marketFigures(token({ market: dex({ updatedAt: at(4 * 24 * 60), priceChange24hPct: 9 }), quote: quote({ change24hPct: null }) }));
    expect(old.price.source).toBe("coingecko");
    expect(old.change).toMatchObject({ value: null, state: "none" });
    const near = marketFigures(token({ market: dex({ updatedAt: at(30) }), quote: quote({ change24hPct: null, asOf: at(10) }) }));
    expect(near.change).toMatchObject({ value: -1, source: "dexscreener" });
  });

  it("no DEX pair: everything from the asset quote, volume labelled as every venue's", () => {
    const f = marketFigures(token({ quote: quote() }));
    expect(f.price.value).toBe(2.1);
    expect(f.volume).toMatchObject({ value: 70_000_000, source: "coingecko", venue: "all" });
    expect(f.marketCap.value).toBe(800_000_000);
  });

  it("crypto without a quote falls back to the DEX pair's market cap, then its FDV", () => {
    expect(marketFigures(token({ market: dex() })).marketCap).toMatchObject({ value: 5_000_000, source: "dexscreener", scope: "token" });
    // FDV is not a market cap: it stays apart, never shown under the market cap's name.
    const fdvOnly = marketFigures(token({ market: dex({ marketCapUsd: null }) }));
    expect(fdvOnly.marketCap).toMatchObject({ value: null, state: "none" });
    expect(fdvOnly.fdvUsd).toBe(9_000_000);
  });

  it("never asked: pending; asked and nothing found: none; a test network: testnet", () => {
    expect(marketFigures(token()).price).toMatchObject({ value: null, state: "pending" });
    expect(marketFigures(token({ marketCheckedAt: at(1) })).price).toMatchObject({ value: null, state: "none" });
    expect(marketFigures(token({ chain: "sepolia" })).price.state).toBe("testnet");
    // A source answered without this one field: that field has no source.
    expect(marketFigures(token({ market: dex({ volume24hUsd: null }) })).volume.state).toBe("none");
  });

  it("a stock: the share's price before the token's own pool; never the pool's token supply as the company's market cap", () => {
    const share = quote({
      priceUsd: 180,
      marketCapUsd: 4.4e12,
      volume24hUsd: null,
      change24hPct: 1.2,
      source: "xstocks",
      asOf: at(50),
      marketCapSource: "sec-edgar",
    });
    const f = marketFigures(token({ assetClass: "stock", stock: stock("NVDA"), market: dex({ priceUsd: 181, updatedAt: at(1) }), quote: share }));
    expect(f.price).toMatchObject({ value: 180, source: "xstocks", scope: "asset" });
    expect(f.marketCap).toMatchObject({ value: 4.4e12, scope: "asset", source: "sec-edgar" });
    expect(f.volume).toMatchObject({ value: 40_000, venue: "dex" });
    const noCap = marketFigures(token({ assetClass: "stock", stock: stock("NVDA"), market: dex() }));
    expect(noCap.marketCap).toMatchObject({ value: null, state: "none" });
    expect(noCap.fdvUsd).toBeNull();
  });

  it("a stock's quote from anything but a share source neither leads the price nor gives a company market cap", () => {
    const jup = quote({ priceUsd: 170, marketCapUsd: 9e9, source: "jupiter", scope: "token", asOf: at(30) });
    const f = marketFigures(token({ assetClass: "stock", stock: stock("NVDA"), market: dex({ priceUsd: 181, updatedAt: at(1) }), quote: jup }));
    expect(f.price).toMatchObject({ value: 181, source: "dexscreener" });
    expect(f.marketCap.value).toBeNull();
  });

  it("an ETF has no market cap: the state says why", () => {
    const f = marketFigures(token({ assetClass: "stock", stock: stock("SPY"), market: dex() }));
    expect(f.marketCap).toMatchObject({ value: null, state: "etf" });
    expect(f.price.value).toBe(2);
  });

  it("the simulator's numbers are labelled as the simulator's", () => {
    expect(marketFigures(token({ chain: "mock", market: dex() })).price.source).toBe("simulator");
  });

  it("stale after MARKET_STALE_MS", () => {
    const f = marketFigures(token({ market: dex({ updatedAt: at(61) }) }));
    expect(isStaleFigure(f.price, T0)).toBe(true);
    expect(isStaleFigure(marketFigures(token({ market: dex() })).price, T0)).toBe(false);
    expect(MARKET_STALE_MS).toBe(60 * 60_000);
  });
});
