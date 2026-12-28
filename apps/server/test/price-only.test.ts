import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_FILL_STATUSES, tradabilitySummary, type VenueQuote } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { NoRouteError } from "../src/chains/evm/errors.ts";
import type { ReadOnlyQuote } from "../src/chains/types.ts";
import { loadConfig } from "../src/config.ts";
import { heldToOurPrice, quotesItHow } from "../src/engine/price-only.ts";
import { assessTradability, lastTradability, quickCheck, worthOfOne } from "../src/engine/tradability.ts";

/** A venue that only says a price (CoW Protocol): what its quote may look like in a measurement, and everything it must not change. */

const quote = (over: Partial<VenueQuote> = {}): VenueQuote => ({
  source: "cow",
  router: null,
  executable: false,
  amountOut: "100",
  priceImpactBps: null,
  error: null,
  verified: false,
  ...over,
});

describe("heldToOurPrice", () => {
  it("keeps a price near our own, on both sides", () => {
    for (const worth of [97.1, 100, 109]) expect(heldToOurPrice(quote(), 100, worth, 300)).toEqual(quote());
  });

  it("a price past the impact limit is no route, for any venue nothing is bought at", () => {
    // Read 2026-12-28: BIOx $100, CoW on Ethereum, 32.51% under the share; NVDLx $100, KyberSwap on BNB Chain, 92.72% under.
    expect(heldToOurPrice(quote(), 100, 67.49, 300)).toMatchObject({
      amountOut: null,
      error: "pays 32.5% less than our own price of the token: not counted as a route",
    });
    const kyber = quote({ source: "kyberswap", priceImpactBps: 12 });
    expect(heldToOurPrice(kyber, 100, 7.28, 300)).toMatchObject({
      source: "kyberswap",
      amountOut: null,
      priceImpactBps: null,
      error: expect.stringMatching(/92\.7% less/),
    });
    // The asker's own limit decides.
    expect(heldToOurPrice(quote(), 100, 95, 1_000).amountOut).toBe("100");
  });

  it("a price too good to be right is no bargain", () => {
    // SSBx the same day: 29% above the share on every venue, so one token is not what its multiplier says.
    expect(heldToOurPrice(quote(), 100, 129, 300)).toMatchObject({ amountOut: null, error: expect.stringMatching(/29\.0% more .* can't be right/) });
  });

  it("without a price of ours a price-only venue counts for nothing, and one the owner can turn on keeps its line", () => {
    expect(heldToOurPrice(quote(), 100, null, 300)).toMatchObject({ amountOut: null, error: expect.stringMatching(/no price of ours/) });
    const kyber = quote({ source: "kyberswap" });
    expect(heldToOurPrice(kyber, 100, null, 300)).toBe(kyber);
  });

  it("leaves a quote that has no amount as it is", () => {
    const none = quote({ amountOut: null, error: "no route" });
    expect(heldToOurPrice(none, 100, null, 300)).toBe(none);
  });
});

it("a sentence says what another venue's quote is good for", () => {
  expect(quotesItHow(quote())).toBe("a price only, not verified by the venue: nothing can be bought there from here");
  expect(quotesItHow(quote({ verified: true }))).toBe("a price only: nothing can be bought there from here");
  expect(quotesItHow(quote({ source: "kyberswap" }))).toBe("not executable here");
});

describe("our own price of one token", () => {
  const share = { priceUsd: 200, unitsPerToken: 1 };
  /** An Ondo token on BNB Chain: nothing says how many shares it is. `dex`: its DEX price and how old it is. */
  const worth = (provider: "ondo" | "xstocks", dex: { usd: number; ageMs: number } | null) =>
    worthOfOne(
      {
        catalog: {
          stockReference: async () => share,
          marketPrice: async () => dex?.usd ?? null,
          marketReadAt: () => (dex ? Date.now() - dex.ageMs : null),
        },
      } as never,
      "bsc",
      "0x1",
      { chain: "bsc", assetClass: "stock", stock: { provider, multiplier: null } } as never,
    );

  it("a share's price only where its shares per token are known", async () => {
    expect(await worth("xstocks", { usd: 40, ageMs: 0 })).toBe(200);
    // NOWon, 2026-12-28: a fifth of a share since the split, so every fair quote read as 80% too low.
    expect(await worth("ondo", { usd: 40, ageMs: 0 })).toBe(40);
    expect(await worth("ondo", null)).toBeNull();
  });

  it("an old DEX price judges nothing", async () => {
    expect(await worth("ondo", { usd: 40, ageMs: 16 * 60_000 })).toBeNull();
  });
});

describe("in a measurement", () => {
  const [, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
  const SHARE_USD = 200;
  let dir: string;
  let app: App;
  let decimals: number;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "diversify-price-only-"));
    app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
    decimals = (await app.catalog.ensure("mock", mBTC)).decimals;
    const stock = { provider: "xstocks" as const, ticker: "KMB", isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null };
    app.store.setTokenStock("mock", mBTC, stock);
    vi.spyOn(app.catalog, "stockReference").mockResolvedValue({ priceUsd: SHARE_USD, unitsPerToken: 1 } as never);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    app.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  /** What $1 buys at `pct` percent under the share's price. */
  const under = (pct: number) => BigInt(Math.round(((1 - pct / 100) / SHARE_USD) * 10 ** decimals));
  const cow = (over: Partial<ReadOnlyQuote> = {}): ReadOnlyQuote => ({
    source: "cow",
    router: null,
    amountOut: under(0.7),
    priceImpactBps: null,
    error: null,
    executable: false,
    verified: false,
    ...over,
  });
  const venues = (...quotes: ReadOnlyQuote[]) => Object.assign(app.chains.mock, { readOnlyQuotes: async () => quotes });
  const noRoute = () => vi.spyOn(app.chains.mock, "quote").mockRejectedValue(new NoRouteError("no route for this token"));
  const assess = async () => (await assessTradability(app, { chain: "mock", token: mBTC, sizesUsd: [1] })).sizes[0]!;

  it("stands beside a token with no route, labelled, and the token still can't be bought", async () => {
    venues(cow());
    noRoute();
    const size = await assess();
    expect(size).toMatchObject({
      status: "NO_BUY_ROUTE",
      buy: null,
      reason: "no route for this token; CoW Protocol quotes it (a price only, not verified by the venue: nothing can be bought there from here)",
      alternatives: [{ source: "cow", executable: false, verified: false, amountOut: under(0.7).toString() }],
    });
    // Neither "available" nor "an alternative route is available": no setting makes it one.
    expect(tradabilitySummary(lastTradability(app.store, "mock", mBTC))).toMatchObject({
      status: "insufficient_liquidity",
      canBuy: false,
      maxTradableUsd: null,
    });
  });

  it("an absurd price is told as such, and names no other venue", async () => {
    venues(cow({ amountOut: under(91) }));
    noRoute();
    const size = await assess();
    expect(size).toMatchObject({ status: "NO_BUY_ROUTE", reason: "no route for this token" });
    expect(size.alternatives).toEqual([
      expect.objectContaining({ source: "cow", amountOut: null, error: "pays 91.0% less than our own price of the token: not counted as a route" }),
    ]);
  });

  it("its outage leaves nothing open: the measurement stands as it would without it", async () => {
    venues(cow({ amountOut: null, unavailable: true, error: "CoW Protocol rate limit reached (HTTP 429)" }));
    noRoute();
    const size = await assess();
    expect(size.status).toBe("NO_BUY_ROUTE");
    expect(NO_FILL_STATUSES.has(size.status)).toBe(true);
    // A venue the owner could turn on still does leave it open.
    venues(cow({ source: "kyberswap", amountOut: null, unavailable: true, error: "KyberSwap rate limit reached (HTTP 429)" }), cow());
    expect((await assess()).status).toBe("PROVIDER_UNAVAILABLE");
  });

  it("changes nothing about a token that can be bought, whatever it says", async () => {
    // The simulator's own price of the token, so that its buy stands near the share's.
    const own = async (...quotes: ReadOnlyQuote[]) => {
      venues(...quotes);
      const { alternatives, ...size } = await assess();
      return { size, alternatives };
    };
    const alone = await own();
    for (const other of [
      cow(),
      cow({ amountOut: under(91) }),
      cow({ amountOut: under(-5), verified: true }),
      cow({ amountOut: null, unavailable: true, error: "down" }),
    ]) {
      const beside = await own(other);
      expect(beside.size).toEqual(alone.size);
      expect(beside.alternatives).toMatchObject([{ source: "cow", executable: false }]);
    }
  });

  it("a person's check of a token with no route shows it too, and says no", async () => {
    venues(cow());
    noRoute();
    expect(await quickCheck(app, { chain: "mock", token: mBTC })).toBe(true);
    const stored = app.store.getKv<{ quick: { status: string; alternatives: unknown[] } }>(`tradability:mock:${mBTC}`)!;
    expect(stored.quick.status).toBe("NO_BUY_ROUTE");
  });
});
