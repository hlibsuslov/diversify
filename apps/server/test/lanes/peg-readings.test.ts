import { afterEach, describe, expect, it, vi } from "vitest";
import { pegHolds } from "@diversify/shared";
import { openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";
import { EventBus } from "../../src/db/events.ts";
import { TokenCatalog } from "../../src/tokens/catalog.ts";
import { PriceService } from "../../src/engine/prices.ts";
import { json, mockFetch } from "../tokens/mockFetch.ts";

afterEach(() => vi.unstubAllGlobals());

const USDT = "0xdac17f958d2ee523a2206206994597c13d831ec7";
const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
// DexScreener's batch answer for Ethereum's USDT as read on 2026-12-25 (tokens/v1/ethereum/<USDT>): the one pair it gave is a Curve
// pool of $1,232 that traded $852 that day. Its price is that pool's last trade.
const PAIR = {
  chainId: "ethereum",
  dexId: "curve",
  pairAddress: "0x1111111111111111111111111111111111111111",
  baseToken: { address: USDT, name: "Tether USD", symbol: "USDT" },
  quoteToken: { address: USDC, name: "USD Coin", symbol: "USDC" },
  priceNative: "0.9996",
  priceUsd: "0.9996",
  volume: { h24: 852.65 },
  liquidity: { usd: 1232.84, base: 738.3861, quote: 494.7494 },
};

/** A catalog that knows Ethereum's USDT, with CoinGecko's price of the asset when given, and the two sources answering as told. */
function service(o: { coingecko?: number; llama?: { price: number; ageSec?: number; confidence?: number } | null }) {
  const store = new Store(openDb(":memory:"));
  const catalog = new TokenCatalog(store, { get: () => ({}) } as never, new EventBus(store));
  store.upsertTokenSeed({
    chain: "ethereum",
    address: USDT,
    symbol: "USDT",
    name: "Tether",
    decimals: 6,
    logoUrl: null,
    source: "tokenlist",
    verified: true,
    tags: [],
  } as never);
  if (o.coingecko !== undefined) {
    const quote = {
      priceUsd: o.coingecko,
      marketCapUsd: null,
      volume24hUsd: null,
      change24hPct: null,
      scope: "asset",
      source: "coingecko",
      asOf: new Date().toISOString(),
    };
    store.db.prepare("UPDATE tokens SET quote = ? WHERE chain = 'ethereum' AND address = ?").run(JSON.stringify(quote), USDT);
  }
  const asked: string[] = [];
  mockFetch((url) => {
    asked.push(url);
    if (url.includes("/tokens/v1/ethereum/")) return json([PAIR]);
    if (url.includes("coins.llama.fi") && o.llama)
      return json({
        coins: {
          [`ethereum:${USDT}`]: {
            price: o.llama.price,
            timestamp: Math.floor(Date.now() / 1000) - (o.llama.ageSec ?? 30),
            confidence: o.llama.confidence ?? 0.99,
          },
        },
      });
    return json({}, 404);
  });
  return { prices: new PriceService(catalog), asked };
}
const usdc = () => ({ usd: 1.0004, readAt: Date.now() });

// ADR 0028: one pool's last trade is not a peg. The pools say $0.9996 in every case below.
describe("a coin's peg is read from two sources", () => {
  it("a de-pegged USDT is not read as pegged from one thin pool's last trade", async () => {
    // What the asset trades at everywhere else, read now: USDT at $0.95 (CoinGecko's price of the asset, the catalog's own witness).
    const { prices } = service({ coingecko: 0.95, llama: { price: 0.9995 } });
    const usdt = await prices.pegPrice("ethereum", USDT);
    expect(usdt).toBeNull();
    // USDT is 5% under its peg by the independent source: a netting against USDC at face value must not happen.
    expect(pegHolds(usdt, usdc(), Date.now())).toBe(false);
  });

  it("the pools alone are no peg: no second source, no netting across coins", async () => {
    expect(await service({ llama: null }).prices.pegPrice("ethereum", USDT)).toBeNull();
  });

  it("the pools and DefiLlama, both fresh and inside the band: the peg holds, at the price further from $1", async () => {
    const { prices, asked } = service({ llama: { price: 0.9992 } });
    const usdt = await prices.pegPrice("ethereum", USDT);
    expect(usdt?.usd).toBe(0.9992);
    expect(pegHolds(usdt, usdc(), Date.now())).toBe(true);
    // Asked again within the minute: DefiLlama is not asked twice.
    await prices.pegPrice("ethereum", USDT);
    expect(asked.filter((u) => u.includes("coins.llama.fi"))).toHaveLength(1);
  });

  it.each([
    ["DefiLlama outside the band", { llama: { price: 0.99 } }],
    ["DefiLlama's price is an hour old", { llama: { price: 1, ageSec: 3_600 } }],
    ["DefiLlama is not sure of its price", { llama: { price: 1, confidence: 0.5 } }],
    ["a third source outside the band, though two agree", { coingecko: 0.996, llama: { price: 1 } }],
  ])("no peg: %s", async (_, o) => {
    expect(await service(o).prices.pegPrice("ethereum", USDT)).toBeNull();
  });
});
