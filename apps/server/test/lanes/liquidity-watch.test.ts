import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIQUIDITY_LADDER_USD, type ChainKey, type Tradability } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, type App } from "../../src/app.ts";
import { NoRouteError } from "../../src/chains/evm/errors.ts";
import { MOCK_TOKENS } from "../../src/chains/mock/driver.ts";
import { loadConfig } from "../../src/config.ts";
import {
  BACKOFF_BASE_MS,
  BACKOFF_MAX_MS,
  FRESH_MS,
  GAP_MS,
  IDLE_MS,
  LiquidityWatch,
  MAX_ATTEMPTS,
  MAX_OWN_SIZES,
  MAX_QUEUE,
  YIELD_MS,
  type LiquidityWatchDeps,
} from "../../src/engine/liquidity-watch.ts";
import { assessTradability, lastTradability, NotInCatalogError } from "../../src/engine/tradability.ts";

// The queue is driven one step at a time with a fake clock and a fake assessment: nothing waits, nothing is quoted.

const WED_OPEN = new Date("2026-12-16T15:00:00Z"); // 10:00 in New York: the regular session
const SAT = new Date("2026-12-19T15:00:00Z");
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const SOL = "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp";

let dir: string;
let app: App;
let clock: Date;
let buys: boolean;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-liquidity-watch-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  clock = WED_OPEN;
  buys = false;
});
afterEach(() => {
  vi.useRealTimers();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

function token(chain: ChainKey, address: string, stock = false) {
  app.store.upsertTokenSeed({ chain, address, symbol: "T", name: "T", decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] });
  if (stock)
    app.store.setTokenStock(chain, address, {
      provider: "xstocks",
      ticker: "NVDA",
      isin: null,
      halted: false,
      multiplier: 1,
      referencePriceUsd: null,
      referenceAt: null,
    });
  return address;
}

function tradability(
  chain: ChainKey,
  tokenAddress: string,
  at: Date,
  status: Tradability["sizes"][number]["status"] = "TRADABLE",
  sizes = [10, 100],
): Tradability {
  return {
    chain,
    token: tokenAddress,
    symbol: "T",
    quoteAsset: "usdc",
    checkedAt: at.toISOString(),
    sizes: sizes.map((usd) => ({
      usd,
      amountIn: String(usd * 1_000_000),
      status,
      reason: null,
      buy: null,
      sell: null,
      alternatives: [],
      roundTripCostPct: 0.1,
      referenceDeviationPct: null,
    })),
    maxTradableUsd: null,
    status,
  };
}

/** Like assessTradability: it stores what it measured. */
function assessing(result: (i: Parameters<LiquidityWatchDeps["assess"]>[0]) => Tradability | Error) {
  return vi.fn(async (i: Parameters<LiquidityWatchDeps["assess"]>[0]) => {
    const r = result(i);
    if (r instanceof Error) throw r;
    app.store.setKv(`tradability:${i.chain}:${i.token}`, r);
    return r;
  });
}
const measure = (i: Parameters<LiquidityWatchDeps["assess"]>[0]) => tradability(i.chain, i.token, clock, "TRADABLE", i.sizesUsd);

function watch(assess: LiquidityWatchDeps["assess"], extra: Partial<LiquidityWatchDeps> = {}) {
  return new LiquidityWatch({
    store: app.store,
    chainEnabled: () => true,
    assess,
    buysDue: () => buys,
    now: () => clock,
    ...extra,
  });
}

describe("enqueue", () => {
  it("deduplicates by chain and token (EVM addresses in any case) and measures once, at the ladder plus the buy's own size", async () => {
    const t = token("ethereum", addr(0xabc));
    const assess = assessing(measure);
    const w = watch(assess);

    expect(w.enqueue({ chain: "ethereum", address: t })).toBe("queued");
    expect(w.enqueue({ chain: "ethereum", address: t.toUpperCase().replace("0X", "0x"), buyUsd: 250 })).toBe("waiting");
    expect(w.enqueue({ chain: "ethereum", address: t, buyUsd: 100 })).toBe("waiting"); // on the ladder already
    expect(w.pending()).toBe(1);
    expect(w.isQueued("ethereum", t)).toBe(true);

    expect(await w.step()).toBe(GAP_MS);
    expect(assess).toHaveBeenCalledTimes(1);
    expect(assess.mock.calls[0]![0]).toEqual({ chain: "ethereum", token: t, sizesUsd: [10, 100, 250, 1_000, 10_000] });
    expect(w.pending()).toBe(0);
    expect(w.isQueued("ethereum", t)).toBe(false);
  });

  it("measures the plain ladder when no size was given, and ignores a buy under $1", async () => {
    const t = token("solana", SOL);
    const assess = assessing(measure);
    const w = watch(assess);
    w.enqueue({ chain: "solana", address: t, buyUsd: 0.4 });
    await w.step();
    expect(assess.mock.calls[0]![0].sizesUsd).toEqual([...LIQUIDITY_LADDER_USD]);
  });

  it("skips a token measured less than 6 h ago, and queues one measured longer ago", () => {
    const young = token("ethereum", addr(1));
    const old = token("ethereum", addr(2));
    app.store.setKv(`tradability:ethereum:${young}`, tradability("ethereum", young, new Date(clock.getTime() - FRESH_MS + 60_000)));
    app.store.setKv(`tradability:ethereum:${old}`, tradability("ethereum", old, new Date(clock.getTime() - FRESH_MS - 60_000)));
    const w = watch(assessing(measure));
    expect(w.enqueue({ chain: "ethereum", address: young })).toBe("fresh");
    expect(w.enqueue({ chain: "ethereum", address: old })).toBe("queued");
    expect(w.pending()).toBe(1);
  });

  it("drops a queued token without a quote when it was measured meanwhile", async () => {
    const t = token("ethereum", addr(3));
    const assess = assessing(measure);
    const w = watch(assess);
    w.enqueue({ chain: "ethereum", address: t });
    app.store.setKv(`tradability:ethereum:${t}`, tradability("ethereum", t, clock)); // someone ran get_tradability
    expect(await w.step()).toBe(0);
    expect(assess).not.toHaveBeenCalled();
    expect(w.pending()).toBe(0);
  });

  it("does nothing on the simulator unless tests drive it, on a chain that is off, or for a token outside the catalog", () => {
    const mockToken = token("mock", addr(4));
    const ethereum = token("ethereum", addr(5));
    expect(watch(assessing(measure)).enqueue({ chain: "mock", address: mockToken })).toBe("skipped");
    expect(watch(assessing(measure), { simulator: true }).enqueue({ chain: "mock", address: mockToken })).toBe("queued");
    expect(watch(assessing(measure), { chainEnabled: (c) => c !== "ethereum" }).enqueue({ chain: "ethereum", address: ethereum })).toBe("skipped");
    expect(watch(assessing(measure)).enqueue({ chain: "ethereum", address: addr(6) })).toBe("skipped");
  });

  it("keeps the latest MAX_OWN_SIZES buy sizes of a queued token, however many looks ask", async () => {
    const t = token("ethereum", addr(0xdef));
    const assess = assessing(measure);
    const w = watch(assess);
    for (let usd = 1; usd <= 40; usd++) w.enqueue({ chain: "ethereum", address: t, buyUsd: usd * 3 });
    await w.step();
    const asked = assess.mock.calls[0]![0].sizesUsd;
    expect(asked.length).toBe(LIQUIDITY_LADDER_USD.length + MAX_OWN_SIZES);
    expect(asked).toEqual(expect.arrayContaining([114, 117, 120]));
  });

  it("measures a buy bigger than the last measurement covers, however young it is", () => {
    const t = token("ethereum", addr(0xdee));
    app.store.setKv(`tradability:ethereum:${t}`, tradability("ethereum", t, clock, "TRADABLE", [1, 10, 100]));
    const w = watch(assessing(measure));
    expect(w.enqueue({ chain: "ethereum", address: t, buyUsd: 80 })).toBe("fresh");
    expect(w.enqueue({ chain: "ethereum", address: t, buyUsd: 1_000 })).toBe("queued");
  });

  it("stops queueing at MAX_QUEUE so a read key can't grow it without bound", () => {
    const w = watch(assessing(measure));
    for (let n = 0; n < MAX_QUEUE; n++) expect(w.enqueue({ chain: "ethereum", address: token("ethereum", addr(1_000 + n)) })).toBe("queued");
    expect(w.enqueue({ chain: "ethereum", address: token("ethereum", addr(9_999)) })).toBe("skipped");
    expect(w.pending()).toBe(MAX_QUEUE);
  });
});

describe("tokenized stocks", () => {
  it("wait in the queue outside the US session, without a quote, and are measured when it opens", async () => {
    const stock = token("solana", SOL, true);
    const coin = token("ethereum", addr(10));
    const assess = assessing(measure);
    const w = watch(assess);
    clock = SAT;
    w.enqueue({ chain: "solana", address: stock });
    expect(w.isQueued("solana", stock)).toBe(true);
    expect(await w.step()).toBe(IDLE_MS);
    expect(assess).not.toHaveBeenCalled();
    expect(w.pending()).toBe(1);

    // A crypto token behind it is not held up by it.
    w.enqueue({ chain: "ethereum", address: coin });
    expect(await w.step()).toBe(GAP_MS);
    expect(assess.mock.calls.map((c) => c[0].token)).toEqual([coin]);

    clock = new Date("2026-12-21T15:00:00Z"); // Monday, 10:00 in New York
    expect(await w.step()).toBe(GAP_MS);
    expect(assess.mock.calls.map((c) => c[0].token)).toEqual([coin, stock]);
    expect(w.pending()).toBe(0);
  });

  it("are not measured before the open or after the close on a trading day either", async () => {
    const stock = token("solana", SOL, true);
    const assess = assessing(measure);
    const w = watch(assess);
    w.enqueue({ chain: "solana", address: stock });
    for (const at of ["2026-12-16T13:00:00Z", "2026-12-16T21:30:00Z"]) {
      clock = new Date(at); // 08:00 and 16:30 in New York
      expect(await w.step()).toBe(IDLE_MS);
    }
    expect(assess).not.toHaveBeenCalled();
  });
});

describe("giving way", () => {
  it("starts nothing while a buy is due, and keeps the token queued", async () => {
    const t = token("ethereum", addr(20));
    const assess = assessing(measure);
    const w = watch(assess);
    w.enqueue({ chain: "ethereum", address: t });
    buys = true;
    expect(await w.step()).toBe(YIELD_MS);
    expect(await w.step()).toBe(YIELD_MS);
    expect(assess).not.toHaveBeenCalled();
    expect(w.isQueued("ethereum", t)).toBe(true);
    buys = false;
    expect(await w.step()).toBe(GAP_MS);
    expect(assess).toHaveBeenCalledTimes(1);
  });

  it("a token somebody looked at goes before the background refresh of the baskets", async () => {
    const a = token("ethereum", addr(21));
    const b = token("ethereum", addr(22));
    const c = token("ethereum", addr(23));
    const assess = assessing(measure);
    const w = watch(assess);
    w.enqueue({ chain: "ethereum", address: a }, { background: true });
    w.enqueue({ chain: "ethereum", address: b }, { background: true });
    w.enqueue({ chain: "ethereum", address: c });
    w.enqueue({ chain: "ethereum", address: b }); // looked at: no longer just background
    await w.step();
    await w.step();
    await w.step();
    expect(assess.mock.calls.map((x) => x[0].token)).toEqual([b, c, a]);
  });
});

describe("errors", () => {
  it("a failing assessment backs the whole queue off, 30 s doubling up to 10 min, and a success resets it", async () => {
    const a = token("ethereum", addr(30));
    const b = token("ethereum", addr(31));
    let failing = true;
    const assess = assessing((i) => (failing ? new Error("Jupiter rate limit reached (HTTP 429)") : measure(i)));
    const w = watch(assess);
    w.enqueue({ chain: "ethereum", address: a });
    w.enqueue({ chain: "ethereum", address: b });

    expect(await w.step()).toBe(BACKOFF_BASE_MS); // a fails
    expect(await w.step()).toBe(BACKOFF_BASE_MS * 2); // b fails: behind a
    expect(assess.mock.calls.map((c) => c[0].token)).toEqual([a, b]);
    expect(w.pending()).toBe(2);

    failing = false;
    expect(await w.step()).toBe(GAP_MS); // a is measured: back to normal
    failing = true;
    expect(await w.step()).toBe(BACKOFF_BASE_MS); // the count started again
  });

  it("caps the wait, drops a token after MAX_ATTEMPTS failures and says so; the next look queues it again", async () => {
    const t = token("ethereum", addr(32));
    const log = vi.fn();
    const assess = assessing(() => new Error("timed out"));
    const w = watch(assess, { log });
    w.enqueue({ chain: "ethereum", address: t });
    const waits: number[] = [];
    for (let n = 0; n < MAX_ATTEMPTS; n++) waits.push(await w.step());
    expect(waits).toEqual([30_000, 60_000, 120_000]);
    expect(w.pending()).toBe(0);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toContain("not measured after 3 tries: timed out");
    expect(w.enqueue({ chain: "ethereum", address: t })).toBe("queued");

    // Many failures in a row never wait longer than the cap.
    const many = watch(assessing(() => new Error("down")));
    for (let n = 0; n < 12; n++) many.enqueue({ chain: "ethereum", address: token("ethereum", addr(100 + n)) });
    let last = 0;
    for (let n = 0; n < 12; n++) last = await many.step();
    expect(last).toBe(BACKOFF_MAX_MS);
  });

  it("a venue that answered nothing at any size is a failure, and the last good measurement stays", async () => {
    const t = token("ethereum", addr(33));
    const good = tradability("ethereum", t, new Date(clock.getTime() - FRESH_MS - 1_000), "TRADABLE", [10, 100]);
    app.store.setKv(`tradability:ethereum:${t}`, good);
    const outage = assessing((i) => tradability(i.chain, i.token, clock, "PROVIDER_UNAVAILABLE", i.sizesUsd));
    const w = watch(outage);
    w.enqueue({ chain: "ethereum", address: t });
    expect(await w.step()).toBe(BACKOFF_BASE_MS);
    expect(lastTradability(app.store, "ethereum", t)).toEqual(good);
    expect(w.isQueued("ethereum", t)).toBe(true);

    // Never measured before: the outage leaves nothing behind (not a reading of "no liquidity" for 6 h).
    const fresh = token("ethereum", addr(34));
    w.enqueue({ chain: "ethereum", address: fresh });
    await w.step();
    await w.step();
    expect(lastTradability(app.store, "ethereum", fresh)).toBeNull();
  });

  it("a Kyber outage beside pinned routes that have none is not 'no liquidity': nothing is kept, and the token is tried again", async () => {
    const [, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
    await app.catalog.ensure("mock", mBTC);
    Object.assign(app.chains.mock, {
      readOnlyQuotes: async () => [
        { source: "kyberswap", router: null, amountOut: null, priceImpactBps: null, error: "KyberSwap rate limit reached (HTTP 429)", unavailable: true },
      ],
    });
    vi.spyOn(app.chains.mock, "quote").mockRejectedValue(new NoRouteError("no route for this token"));
    const w = watch((i) => assessTradability(app, i), { simulator: true });
    w.enqueue({ chain: "mock", address: mBTC });
    expect(await w.step()).toBe(BACKOFF_BASE_MS);
    expect(lastTradability(app.store, "mock", mBTC)).toBeNull();
    expect(w.isQueued("mock", mBTC)).toBe(true);
  });

  it("a half answer is retried with the last good measurement kept, and only the last try keeps it", async () => {
    const t = token("ethereum", addr(36));
    const good = tradability("ethereum", t, new Date(clock.getTime() - FRESH_MS - 1_000), "TRADABLE", [10, 100]);
    app.store.setKv(`tradability:ethereum:${t}`, good);
    const half = assessing((i) => {
      const r = tradability(i.chain, i.token, clock, "TRADABLE", i.sizesUsd);
      r.sizes = r.sizes.map((s) => (s.usd >= 1_000 ? { ...s, status: "PROVIDER_UNAVAILABLE" as const } : s));
      return r;
    });
    const w = watch(half);
    w.enqueue({ chain: "ethereum", address: t });
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      await w.step();
      expect(lastTradability(app.store, "ethereum", t)).toEqual(good);
      expect(w.isQueued("ethereum", t)).toBe(true);
    }
    expect(await w.step()).toBe(GAP_MS);
    expect(lastTradability(app.store, "ethereum", t)?.sizes.map((s) => s.status)).toEqual([
      "TRADABLE",
      "TRADABLE",
      "PROVIDER_UNAVAILABLE",
      "PROVIDER_UNAVAILABLE",
    ]);
    expect(w.isQueued("ethereum", t)).toBe(false);
  });

  it("a token that left the catalog is dropped without a pause", async () => {
    const t = token("ethereum", addr(35));
    const w = watch(assessing(() => new NotInCatalogError(t)));
    w.enqueue({ chain: "ethereum", address: t });
    expect(await w.step()).toBe(0);
    expect(w.pending()).toBe(0);
  });
});

describe("market data", () => {
  it("reads pools and volume along with a measurement when the token has none, and a failure there changes nothing", async () => {
    const t = token("ethereum", addr(40));
    const refresh = vi.fn((chain: ChainKey, address: string) => Promise.reject(new Error(`dexscreener down for ${chain} ${address}`)));
    const assess = assessing(measure);
    const w = watch(assess, { refreshMarket: refresh });
    w.enqueue({ chain: "ethereum", address: t });
    expect(await w.step()).toBe(GAP_MS);
    expect(refresh).toHaveBeenCalledWith("ethereum", t);
    expect(assess).toHaveBeenCalledTimes(1);

    const known = token("ethereum", addr(41));
    app.store.setTokenMarket("ethereum", known, {
      priceUsd: 1,
      liquidityUsd: 1,
      volume24hUsd: 1,
      fdvUsd: null,
      marketCapUsd: null,
      priceChange24hPct: null,
      pairCreatedAt: null,
      topPairUrl: null,
      updatedAt: clock.toISOString(),
      poolsUsd: 5,
      poolCount: 1,
      poolsAt: clock.toISOString(),
    });
    refresh.mockClear();
    w.enqueue({ chain: "ethereum", address: known });
    await w.step();
    expect(refresh).not.toHaveBeenCalled();

    // Prices refreshed a minute ago, pools a day ago: the pools are read again (the trust floor must not go stale).
    const kept = token("ethereum", addr(42));
    const dayAgo = new Date(clock.getTime() - 24 * 3_600_000).toISOString();
    app.store.setTokenMarket("ethereum", kept, {
      priceUsd: 1,
      liquidityUsd: 1,
      volume24hUsd: 1,
      fdvUsd: null,
      marketCapUsd: null,
      priceChange24hPct: null,
      pairCreatedAt: null,
      topPairUrl: null,
      updatedAt: clock.toISOString(),
      poolsUsd: 5,
      poolCount: 1,
      poolsAt: dayAgo,
    });
    w.enqueue({ chain: "ethereum", address: kept });
    await w.step();
    expect(refresh).toHaveBeenCalledWith("ethereum", kept);
  });
});

describe("the baskets' refresh", () => {
  function strategy(basketId: string, enabled: boolean) {
    return app.store.saveStrategy(null, "mock", {
      name: "S",
      enabled,
      walletId: "w",
      triggerAssets: ["*"],
      percentBps: 5000,
      allocation: { mode: "basket", basketId },
      maxAssetsPerBuy: 1,
      schedule: { mode: "per_deposit" },
      minBatchUsd: null,
      maxFeePct: 2,
      feeLevel: "economy",
      minDepositUsd: null,
      minTradeUsd: null,
      maxTradeUsd: null,
      dailyCapUsd: null,
      slippageBps: 100,
      maxPriceImpactBps: 300,
      minLiquidityUsd: null,
      unavailableFunds: "keep",
      onClose: "ask",
      stockRules: { tradingHours: "market_hours", maxPremiumPct: 2, closedMarket: "wait" },
      dex: "auto",
      destination: { mode: "hold" },
    } as never);
  }

  it("queues the items of enabled strategies' baskets and their alternatives, in the background, and nothing else", async () => {
    app.store.insertWallet({ id: "w", chain: "mock", address: "0xabc", label: "w", role: "deposit", secret: null });
    const [a, alt, b, other] = [1, 2, 3, 4].map((n) => token("ethereum", addr(50 + n)));
    const live = app.store.saveBasket(null, {
      name: "live",
      chain: "ethereum",
      description: "",
      sector: "",
      items: [
        { token: a!, weightBps: 5_000, alternatives: [alt!] },
        { token: b!, weightBps: 3_000 },
        { token: "cash", weightBps: 2_000 },
      ],
    });
    const idle = app.store.saveBasket(null, { name: "idle", chain: "ethereum", description: "", sector: "", items: [{ token: other!, weightBps: 10_000 }] });
    strategy(live.id, true);
    strategy(idle.id, false);

    const assess = assessing(measure);
    const w = watch(assess);
    expect(w.queueBaskets()).toBe(3);
    expect(w.isQueued("ethereum", a!) && w.isQueued("ethereum", alt!) && w.isQueued("ethereum", b!)).toBe(true);
    expect(w.isQueued("ethereum", other!)).toBe(false);
    // Again: nothing new, and what is fresh is left alone.
    expect(w.queueBaskets()).toBe(0);
    for (let n = 0; n < 3; n++) await w.step();
    expect(w.queueBaskets()).toBe(0);
    expect(assess).toHaveBeenCalledTimes(3);
  });
});

describe("running", () => {
  it("start() works through the queue by itself on a timer, and stop() ends it", async () => {
    vi.useFakeTimers();
    const [a, b] = [60, 61].map((n) => token("ethereum", addr(n)));
    const assess = assessing(measure);
    const w = watch(assess);
    w.enqueue({ chain: "ethereum", address: a! });
    w.enqueue({ chain: "ethereum", address: b! });
    w.start();
    await vi.advanceTimersByTimeAsync(1);
    expect(assess).toHaveBeenCalledTimes(1); // one at a time
    await vi.advanceTimersByTimeAsync(GAP_MS - 100);
    expect(assess).toHaveBeenCalledTimes(1); // the pause between tokens
    await vi.advanceTimersByTimeAsync(200);
    expect(assess).toHaveBeenCalledTimes(2);
    w.stop();
    w.enqueue({ chain: "ethereum", address: token("ethereum", addr(62)) });
    await vi.advanceTimersByTimeAsync(GAP_MS * 3);
    expect(assess).toHaveBeenCalledTimes(2);
  });
});
