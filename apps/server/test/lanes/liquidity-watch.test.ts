import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIQUIDITY_LADDER_USD, LIQUIDITY_REFRESH_MS, liquidityProfile, MAX_BASKET_ITEMS, type ChainKey, type Tradability } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, type App } from "../../src/app.ts";
import { NoRouteError } from "../../src/chains/evm/errors.ts";
import { MOCK_TOKENS } from "../../src/chains/mock/driver.ts";
import { loadConfig } from "../../src/config.ts";
import { LOOKED_SHARE, MEASURE_BUDGET, MeasureBudget } from "../../src/engine/liquidity-budget.ts";
import {
  BACKOFF_BASE_MS,
  BACKOFF_MAX_MS,
  COOLDOWN_BASE_MS,
  COOLDOWN_MAX_MS,
  GAP_MS,
  IDLE_MS,
  LiquidityWatch,
  MAX_ATTEMPTS,
  MAX_LOOKED,
  MAX_OWN_SIZES,
  MAX_QUEUE,
  PRIORITY,
  YIELD_MS,
  type LiquidityWatchDeps,
} from "../../src/engine/liquidity-watch.ts";
import { mergeMeasurement } from "../../src/engine/measurements.ts";
import { previewPlacement, type PlacementDeps } from "../../src/engine/placement.ts";
import { assessTradability, buysDue, lastTradability, NotInCatalogError } from "../../src/engine/tradability.ts";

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

/** A deep token: $10 to $10k all at 0.05% one way. */
const deep = (chain: ChainKey, t: string, at: Date) => tradability(chain, t, at, "TRADABLE", [...LIQUIDITY_LADDER_USD]);
/** Hours before the clock. */
const ago = (h: number) => new Date(clock.getTime() - h * 3_600_000);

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
    expect(assess.mock.calls[0]![0]).toEqual({ chain: "ethereum", token: t, sizesUsd: [10, 100, 250, 1_000, 10_000], stopAfterNoFill: true });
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

  it("drops a queued token without a quote when it was measured meanwhile", async () => {
    const t = token("ethereum", addr(3));
    const assess = assessing(measure);
    const w = watch(assess);
    w.enqueue({ chain: "ethereum", address: t });
    app.store.setKv(`tradability:ethereum:${t}`, tradability("ethereum", t, clock)); // someone ran get_tradability
    expect(await w.step()).toBe(IDLE_MS);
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
    for (let usd = 1; usd <= 33; usd++) w.enqueue({ chain: "ethereum", address: t, buyUsd: usd * 3 });
    await w.step();
    const asked = assess.mock.calls[0]![0].sizesUsd;
    expect(asked.length).toBe(LIQUIDITY_LADDER_USD.length + MAX_OWN_SIZES);
    expect(asked).toEqual(expect.arrayContaining([93, 96, 99]));
  });

  it("measures a buy bigger than the last measurement covers, however young it is; not one past a size that didn't fill", () => {
    const t = token("ethereum", addr(0xdee));
    app.store.setKv(`tradability:ethereum:${t}`, tradability("ethereum", t, clock, "TRADABLE", [1, 10, 100]));
    const w = watch(assessing(measure));
    expect(w.enqueue({ chain: "ethereum", address: t, buyUsd: 80 })).toBe("fresh");
    expect(w.enqueue({ chain: "ethereum", address: t, buyUsd: 1_000 })).toBe("queued");

    const stopped = token("ethereum", addr(0xded));
    const t2 = tradability("ethereum", stopped, clock, "TRADABLE", [10, 100]);
    t2.sizes[1]!.status = "INSUFFICIENT_LIQUIDITY";
    app.store.setKv(`tradability:ethereum:${stopped}`, t2);
    expect(w.enqueue({ chain: "ethereum", address: stopped, buyUsd: 5_000 })).toBe("fresh");
  });

  it("checks every own size: one that failed doesn't stand for a smaller one still unmeasured", async () => {
    const t = token("ethereum", addr(0xdef));
    const w = watch(assessing(measure));
    w.enqueue({ chain: "ethereum", address: t, buyUsd: 1_500 });
    w.enqueue({ chain: "ethereum", address: t, buyUsd: 150 });
    // Measured by hand meanwhile: $100 fills, $1,000 doesn't. That answers $1,500 and says nothing about $150.
    const partial = tradability("ethereum", t, clock, "TRADABLE", [10, 100, 1_000]);
    partial.sizes[2]!.status = "INSUFFICIENT_LIQUIDITY";
    app.store.setKv(`tradability:ethereum:${t}`, partial);
    await w.step();
    expect(lastTradability(app.store, "ethereum", t)?.sizes.map((s) => s.usd)).toContain(150);
  });

  it("a measurement covers a buy by the caller's own cost limit, until it is measured at its size", async () => {
    const t = token("ethereum", addr(0xdf0));
    const before = tradability("ethereum", t, ago(1), "TRADABLE", [10, 100, 1_000]);
    before.sizes[2]!.roundTripCostPct = 2; // 1% one way: within the default 1.5%, over a limit of 0.5%
    app.store.setKv(`tradability:ethereum:${t}`, before);
    const w = watch(assessing(measure));
    expect(w.enqueue({ chain: "ethereum", address: t, buyUsd: 150 })).toBe("fresh");
    expect(w.enqueue({ chain: "ethereum", address: t, buyUsd: 150 }, { maxCostPct: 0.5 })).toBe("queued");
    await w.step();
    expect(lastTradability(app.store, "ethereum", t)?.sizes.map((s) => s.usd)).toContain(150);
  });

  it("stops queueing at MAX_QUEUE so a read key can't grow it without bound", () => {
    const w = watch(assessing(measure));
    for (let n = 0; n < MAX_QUEUE; n++) expect(w.enqueue({ chain: "ethereum", address: token("ethereum", addr(1_000 + n)) })).toBe("queued");
    expect(w.enqueue({ chain: "ethereum", address: token("ethereum", addr(9_999)) })).toBe("skipped");
    expect(w.pending()).toBe(MAX_QUEUE);
  });
});

describe("re-measuring by class (ADR 0007)", () => {
  it("keeps a deep token 24 h, an ok one 12 h, a thin one 6 h", () => {
    expect(LIQUIDITY_REFRESH_MS).toEqual({ deep: 24 * 3_600_000, ok: 12 * 3_600_000, thin: 6 * 3_600_000 });
    const w = watch(assessing(measure));
    const cases: [string, (t: string, at: Date) => Tradability, number][] = [
      ["deep", (t, at) => deep("ethereum", t, at), 24],
      ["ok", (t, at) => tradability("ethereum", t, at, "TRADABLE", [10, 100]), 12],
      ["thin", (t, at) => tradability("ethereum", t, at, "EXCESSIVE_PRICE_IMPACT", [10, 100]), 6],
    ];
    let n = 0x700;
    for (const [grade, make, hours] of cases) {
      const young = token("ethereum", addr(n++));
      const old = token("ethereum", addr(n++));
      app.store.setKv(`tradability:ethereum:${young}`, make(young, ago(hours - 0.1)));
      app.store.setKv(`tradability:ethereum:${old}`, make(old, ago(hours + 0.1)));
      expect([grade, w.enqueue({ chain: "ethereum", address: young })]).toEqual([grade, "fresh"]);
      expect([grade, w.enqueue({ chain: "ethereum", address: old })]).toEqual([grade, "queued"]);
    }
  });

  it("a token about to be bought is measured again past 20 h, whatever its class, so the slice cap has a measurement", () => {
    const t = token("ethereum", addr(0x710));
    app.store.setKv(`tradability:ethereum:${t}`, deep("ethereum", t, ago(21)));
    const w = watch(assessing(measure));
    expect(w.enqueue({ chain: "ethereum", address: t }, { priority: PRIORITY.basket })).toBe("fresh");
    expect(w.enqueue({ chain: "ethereum", address: t }, { priority: PRIORITY.buySoon })).toBe("queued");
  });
});

describe("tokenized stocks (ADR 0007)", () => {
  it("are measured at any hour, and the profile says the session was closed", async () => {
    const stock = token("solana", SOL, true);
    const assess = assessing(measure);
    const w = watch(assess);
    clock = SAT;
    expect(w.enqueue({ chain: "solana", address: stock })).toBe("queued");
    expect(await w.step()).toBe(GAP_MS);
    expect(assess).toHaveBeenCalledTimes(1);
    const t = lastTradability(app.store, "solana", stock)!;
    expect(liquidityProfile("solana", stock, t, { now: clock.toISOString(), stock: true }).session).toBe("closed");
    expect(liquidityProfile("solana", stock, t, { now: clock.toISOString() }).session).toBeNull();
  });

  it("one measured off-session is measured again while the session runs; one measured in it is not", () => {
    const off = token("solana", SOL, true);
    const on = token("solana", "So11111111111111111111111111111111111111112", true);
    const coin = token("ethereum", addr(0x720));
    app.store.setKv(`tradability:solana:${off}`, deep("solana", off, new Date("2026-12-16T12:00:00Z"))); // 07:00 in New York
    app.store.setKv(`tradability:solana:${on}`, deep("solana", on, new Date("2026-12-16T14:45:00Z"))); // 09:45
    app.store.setKv(`tradability:ethereum:${coin}`, deep("ethereum", coin, new Date("2026-12-16T12:00:00Z")));
    const w = watch(assessing(measure));
    clock = new Date("2026-12-16T12:30:00Z"); // still before the open
    expect(w.enqueue({ chain: "solana", address: off })).toBe("fresh");
    clock = WED_OPEN;
    expect(w.enqueue({ chain: "solana", address: off })).toBe("queued");
    expect(w.enqueue({ chain: "solana", address: on })).toBe("fresh");
    expect(w.enqueue({ chain: "ethereum", address: coin })).toBe("fresh");
  });
});

describe("a stock's night", () => {
  const EVENING = new Date("2026-12-16T22:00:00Z"); // 17:00 in New York
  it("doesn't spend the budget on a stock measured in the last session, whatever its class; after a day it does", () => {
    const thin = token("solana", SOL, true);
    const coin = token("ethereum", addr(0x730));
    for (const [chain, t] of [
      ["solana", thin],
      ["ethereum", coin],
    ] as const)
      app.store.setKv(`tradability:${chain}:${t}`, tradability(chain, t, WED_OPEN, "EXCESSIVE_PRICE_IMPACT"));
    const w = watch(assessing(measure));
    clock = EVENING;
    expect(w.enqueue({ chain: "solana", address: thin })).toBe("fresh");
    expect(w.enqueue({ chain: "ethereum", address: coin })).toBe("queued");
    clock = new Date("2026-12-17T14:00:00Z"); // 09:00, 23 h later
    expect(w.enqueue({ chain: "solana", address: thin })).toBe("fresh");
    clock = new Date("2026-12-19T15:00:00Z"); // Saturday
    expect(w.enqueue({ chain: "solana", address: thin })).toBe("queued");
  });

  it("a venue that is shut doesn't erase what it quoted less than a day ago", () => {
    const prev = deep("solana", SOL, WED_OPEN);
    const shut = tradability("solana", SOL, EVENING, "MARKET_CLOSED", [...LIQUIDITY_LADDER_USD]);
    for (const s of shut.sizes) s.roundTripCostPct = null;
    const merged = mergeMeasurement(prev, shut, false, EVENING.getTime())!;
    expect(merged.sizes.map((s) => s.status)).toEqual(prev.sizes.map((s) => s.status));
    expect(merged.checkedAt).toBe(WED_OPEN.toISOString());
    expect(mergeMeasurement(prev, shut, false, SAT.getTime())!.status).toBe("MARKET_CLOSED");
  });
});

describe("priorities", () => {
  it("about to be bought, then the baskets, then what was looked at; in order of arrival within each", async () => {
    const [a, b, c, d] = [0x730, 0x731, 0x732, 0x733].map((n) => token("ethereum", addr(n)));
    const assess = assessing(measure);
    const w = watch(assess);
    w.enqueue({ chain: "ethereum", address: a! });
    w.enqueue({ chain: "ethereum", address: b! }, { priority: PRIORITY.basket });
    w.enqueue({ chain: "ethereum", address: c! }, { priority: PRIORITY.buySoon });
    w.enqueue({ chain: "ethereum", address: d! }, { priority: PRIORITY.basket });
    w.enqueue({ chain: "ethereum", address: a! }, { priority: PRIORITY.buySoon }); // now about to be bought: moves up
    expect([a, b, c, d].map((t) => w.position("ethereum", t!))).toEqual([1, 3, 2, 4]);
    for (let n = 0; n < 4; n++) await w.step();
    expect(assess.mock.calls.map((x) => x[0].token)).toEqual([a, c, b, d]);
  });

  it("a look queues at most 10 new tokens, and a newer look takes the place of an older one", () => {
    const w = watch(assessing(measure));
    const first = Array.from({ length: 12 }, (_, i) => ({ chain: "ethereum" as const, address: token("ethereum", addr(0x800 + i)) }));
    const r = w.enqueueLook(first);
    expect(r.filter((x) => x === "queued")).toHaveLength(MAX_LOOKED);
    expect(r.slice(MAX_LOOKED)).toEqual(["skipped", "skipped"]);
    expect(w.pending()).toBe(MAX_LOOKED);

    const second = Array.from({ length: 4 }, (_, i) => ({ chain: "ethereum" as const, address: token("ethereum", addr(0x900 + i)) }));
    expect(w.enqueueLook(second)).toEqual(["queued", "queued", "queued", "queued"]);
    expect(w.pending()).toBe(MAX_LOOKED);
    // The oldest of the first look gave way; the newest look is all there.
    expect(w.isQueued("ethereum", first[0]!.address)).toBe(false);
    expect(w.isQueued("ethereum", first[6]!.address)).toBe(true);
    for (const t of second) expect(w.isQueued("ethereum", t.address)).toBe(true);
    // Tokens of the baskets are not looks: they never give way to one.
    const basket = token("ethereum", addr(0x950));
    w.enqueue({ chain: "ethereum", address: basket }, { priority: PRIORITY.basket });
    w.enqueueLook(Array.from({ length: 10 }, (_, i) => ({ chain: "ethereum" as const, address: token("ethereum", addr(0xa00 + i)) })));
    expect(w.isQueued("ethereum", basket)).toBe(true);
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

  it("waits for its share of a provider, and meanwhile measures a token of another one", async () => {
    const sol = token("solana", SOL);
    const eth = token("ethereum", addr(0x740));
    const eth2 = token("ethereum", addr(0x741));
    const budget = new MeasureBudget(app.store, { jupiterKeyed: () => false });
    const assess = assessing(measure);
    const w = watch(assess, { budget });
    w.enqueue({ chain: "solana", address: sol });
    w.enqueue({ chain: "ethereum", address: eth });
    w.enqueue({ chain: "ethereum", address: eth2 });
    budget.spend("jupiter", 90, clock.getTime()); // ten minutes of Jupiter's share spent (a buy's worth of other measuring)
    expect(await w.step()).toBe(GAP_MS);
    expect(assess.mock.calls.map((x) => x[0].token)).toEqual([eth]);
    // Ethereum's share: 4 sizes × 3 requests at 20 a minute is 36 s; Jupiter's is still spent. It looks again in 5 s.
    expect(await w.step()).toBe(IDLE_MS);
    expect(assess).toHaveBeenCalledTimes(1);
    clock = new Date(clock.getTime() + 36_000);
    expect(await w.step()).toBe(GAP_MS);
    expect(assess.mock.calls.map((x) => x[0].token)).toEqual([eth, eth2]);
    expect(w.isQueued("solana", sol)).toBe(true);
    clock = new Date(clock.getTime() + 10 * 60_000);
    expect(await w.step()).toBe(GAP_MS);
    expect(w.pending()).toBe(0);
  });
});

describe("a day's budget", () => {
  it("used up by looks, it still has room for a token about to be bought", async () => {
    const looked = token("ethereum", addr(0x750));
    const bought = token("ethereum", addr(0x751));
    const budget = new MeasureBudget(app.store, { jupiterKeyed: () => false });
    const dayBefore = clock.getTime();
    budget.spend("evm", MEASURE_BUDGET.evm.perDay * LOOKED_SHARE, dayBefore);
    clock = new Date(Math.min(dayBefore + 3 * 3_600_000, Date.parse(`${clock.toISOString().slice(0, 10)}T23:30:00Z`)));
    const assess = assessing(measure);
    const w = watch(assess, { budget });
    w.enqueue({ chain: "ethereum", address: looked });
    w.enqueue({ chain: "ethereum", address: bought }, { priority: PRIORITY.buySoon });
    expect(await w.step()).toBe(GAP_MS);
    clock = new Date(clock.getTime() + 10 * 60_000);
    await w.step();
    expect(assess.mock.calls.map((x) => x[0].token)).toEqual([bought]);
    expect(w.isQueued("ethereum", looked)).toBe(true);
  });
});

describe("a full basket (60 tokens: 30 stocks on Solana, 18 on BNB Smart Chain, 12 on Ethereum)", () => {
  /** Steps the queue on its own clock until `done`; returns the minutes it took. */
  async function run(w: LiquidityWatch, done: () => boolean): Promise<number> {
    const start = clock.getTime();
    for (let i = 0; i < 20_000 && !done(); i++) clock = new Date(clock.getTime() + Math.max(1_000, await w.step()));
    return Math.round((clock.getTime() - start) / 60_000);
  }
  const sol = (i: number) => `So${"ABCDEFGHJK"[Math.floor(i / 10)]}${"ABCDEFGHJK"[i % 10]}${"1".repeat(40)}`;
  function basket(w: LiquidityWatch): void {
    for (let i = 0; i < 30; i++) w.enqueue({ chain: "solana", address: token("solana", sol(i), true), buyUsd: 3 }, { priority: PRIORITY.basket });
    for (let i = 0; i < 18; i++) w.enqueue({ chain: "bsc", address: token("bsc", addr(0x900 + i), true), buyUsd: 3 }, { priority: PRIORITY.basket });
    for (let i = 0; i < 12; i++) w.enqueue({ chain: "ethereum", address: token("ethereum", addr(0x900 + i), true), buyUsd: 3 }, { priority: PRIORITY.basket });
  }

  it.each([
    ["without a Jupiter key: 100 minutes, and four rounds a day take 90% of the day's budget", false, 100, 0.9],
    ["with a key: 50 minutes and 30% of it", true, 50, 0.3],
  ])("is measured once %s (Solana sets the time)", async (_, keyed, minutes, ofDay) => {
    const budget = new MeasureBudget(app.store, { jupiterKeyed: () => keyed });
    const w = watch(assessing(measure), { budget });
    basket(w);
    expect(w.pending()).toBe(MAX_BASKET_ITEMS);
    // 30 stocks at five sizes (the ladder and the buy's own) are 30 requests each: 900 at 9 a minute, or at 18.
    const took = await run(w, () => w.pending() === 0);
    expect(took).toBeGreaterThanOrEqual(minutes - 5);
    expect(took).toBeLessThanOrEqual(minutes + 5);
    expect(budget.usedToday("jupiter", clock.getTime())).toBe(900);
    // The EVM chains' 30 tokens are done in 45 minutes beside it (900 requests at 20 a minute).
    expect(budget.usedToday("evm", clock.getTime())).toBe(900);
    // Thin tokens are measured every 6 h: four rounds a day. Without a key that leaves 400 requests for everything else on Solana.
    expect((4 * 900) / MEASURE_BUDGET.jupiter[keyed ? "keyed" : "keyless"].perDay).toBe(ofDay);
  });

  it("doesn't keep a token about to be bought waiting: it is next, after the pace of the one measurement before it", async () => {
    const budget = new MeasureBudget(app.store, { jupiterKeyed: () => false });
    const assess = assessing(measure);
    const w = watch(assess, { budget });
    basket(w);
    await run(w, () => assess.mock.calls.filter((c) => c[0].chain === "solana").length === 3);
    const soon = token("solana", sol(99), true);
    w.enqueue({ chain: "solana", address: soon, buyUsd: 3 }, { priority: PRIORITY.buySoon });
    expect(w.position("solana", soon)).toBe(1);
    const waited = await run(w, () => !w.isQueued("solana", soon));
    // One stock's 30 requests at 9 a minute: at most 3.3 minutes, with 27 of the basket's Solana tokens still queued behind it.
    expect(waited).toBeLessThanOrEqual(4);
    expect(assess.mock.calls.filter((c) => c[0].chain === "solana").at(-1)![0].token).toBe(soon);
    expect(w.pending()).toBeGreaterThan(27);
  });
});

describe("partial profiles (ADR 0007)", () => {
  it("the ladder stops at the first size that doesn't fill: larger sizes are not quoted", async () => {
    const [, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
    await app.catalog.ensure("mock", mBTC);
    const real = app.chains.mock.quote.bind(app.chains.mock);
    const quote = vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => {
      // Any buy over $500 finds no route.
      if (req.assetOut === mBTC && req.amountIn > 500n * 10n ** 6n) throw new NoRouteError("no route for this amount");
      return real(req);
    });
    const w = watch((i) => assessTradability(app, i), { simulator: true });
    w.enqueue({ chain: "mock", address: mBTC });
    await w.step();
    const t = lastTradability(app.store, "mock", mBTC)!;
    expect(t.sizes.map((s) => [s.usd, s.status])).toEqual([
      [10, "TRADABLE"],
      [100, "TRADABLE"],
      [1_000, "NO_BUY_ROUTE"],
    ]);
    expect(quote.mock.calls.some((c) => c[0].amountIn >= 10_000n * 10n ** 6n)).toBe(false);
  });

  it("keeps the answered sizes, retries only the missing ones, and stores the whole once they come", async () => {
    const t = token("ethereum", addr(36));
    let down = true;
    const assess = assessing((i) => {
      const r = tradability(i.chain, i.token, clock, "TRADABLE", i.sizesUsd);
      if (down) r.sizes = r.sizes.map((s) => (s.usd >= 1_000 ? { ...s, status: "PROVIDER_UNAVAILABLE" as const } : s));
      return r;
    });
    const w = watch(assess);
    w.enqueue({ chain: "ethereum", address: t });
    expect(await w.step()).toBe(BACKOFF_BASE_MS);
    // What answered is kept at once; the panel shows it.
    expect(lastTradability(app.store, "ethereum", t)?.sizes.map((s) => s.status)).toEqual([
      "TRADABLE",
      "TRADABLE",
      "PROVIDER_UNAVAILABLE",
      "PROVIDER_UNAVAILABLE",
    ]);
    expect(w.isQueued("ethereum", t)).toBe(true);

    down = false;
    clock = new Date(clock.getTime() + BACKOFF_BASE_MS);
    expect(await w.step()).toBe(GAP_MS);
    expect(assess.mock.calls[1]![0].sizesUsd).toEqual([1_000, 10_000]);
    const after = lastTradability(app.store, "ethereum", t)!;
    expect(after.sizes.map((s) => [s.usd, s.status])).toEqual([
      [10, "TRADABLE"],
      [100, "TRADABLE"],
      [1_000, "TRADABLE"],
      [10_000, "TRADABLE"],
    ]);
    // The measurement is as old as its oldest size.
    expect(after.checkedAt).toBe(WED_OPEN.toISOString());
    expect(w.isQueued("ethereum", t)).toBe(false);
  });

  it("a size the venue didn't answer keeps its last answer when it is less than a day old", () => {
    const prev = deep("ethereum", addr(1), ago(3));
    const next = deep("ethereum", addr(1), clock);
    next.sizes[3]!.status = "PROVIDER_UNAVAILABLE";
    const merged = mergeMeasurement(prev, next, false, clock.getTime())!;
    expect(merged.sizes.map((s) => s.status)).toEqual(["TRADABLE", "TRADABLE", "TRADABLE", "TRADABLE"]);
    expect(merged.checkedAt).toBe(ago(3).toISOString());
    // A day old: not kept.
    const older = mergeMeasurement(deep("ethereum", addr(1), ago(25)), next, false, clock.getTime())!;
    expect(older.sizes[3]!.status).toBe("PROVIDER_UNAVAILABLE");
    expect(older.checkedAt).toBe(clock.toISOString());
    // Nothing answered at all: nothing to store.
    const none = tradability("ethereum", addr(1), clock, "PROVIDER_UNAVAILABLE", [10, 100]);
    expect(mergeMeasurement(null, none, false, clock.getTime())).toBeNull();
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
    expect(await w.step()).toBe(BACKOFF_BASE_MS * 2); // b fails: a waits out its backoff
    expect(assess.mock.calls.map((c) => c[0].token)).toEqual([a, b]);
    expect(w.pending()).toBe(2);

    failing = false;
    clock = new Date(clock.getTime() + BACKOFF_BASE_MS);
    expect(await w.step()).toBe(GAP_MS); // a is measured: back to normal
    failing = true;
    clock = new Date(clock.getTime() + BACKOFF_BASE_MS * 2);
    expect(await w.step()).toBe(BACKOFF_BASE_MS); // the count started again
  });

  it("after MAX_ATTEMPTS failures a token cools down, 1 h doubling to 24 h; a look doesn't bring it back sooner", async () => {
    const t = token("ethereum", addr(32));
    const log = vi.fn();
    const assess = assessing(() => new Error("timed out"));
    const w = watch(assess, { log });
    w.enqueue({ chain: "ethereum", address: t });
    const tryAll = async () => {
      for (let n = 0; n < MAX_ATTEMPTS; n++) {
        await w.step();
        clock = new Date(clock.getTime() + BACKOFF_MAX_MS);
      }
    };
    await tryAll();
    expect(assess).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toContain("not measured after 3 tries: timed out");
    expect(w.isQueued("ethereum", t)).toBe(false);
    expect(w.pending()).toBe(0);

    // The panel looks again and again: nothing is queued, nothing is quoted.
    for (let n = 0; n < 5; n++) expect(w.enqueueLook([{ chain: "ethereum", address: t }])).toEqual(["waiting"]);
    expect(await w.step()).toBe(IDLE_MS);
    expect(assess).toHaveBeenCalledTimes(MAX_ATTEMPTS);

    // An hour after it cooled down, it is tried again; failing again, it cools down for two.
    clock = new Date(clock.getTime() + COOLDOWN_BASE_MS);
    await tryAll();
    expect(assess).toHaveBeenCalledTimes(2 * MAX_ATTEMPTS);
    clock = new Date(clock.getTime() + COOLDOWN_BASE_MS);
    expect(await w.step()).toBe(IDLE_MS);
    clock = new Date(clock.getTime() + COOLDOWN_BASE_MS);
    await w.step();
    expect(assess).toHaveBeenCalledTimes(2 * MAX_ATTEMPTS + 1);
    expect(COOLDOWN_MAX_MS).toBe(24 * 3_600_000);
  });

  it("tokens cooling down never fill the queue: a token about to be bought is still queued, and they are kept to half of it", async () => {
    const w = watch(assessing(() => new Error("timed out")));
    const dead = Array.from({ length: MAX_QUEUE }, (_, i) => token("ethereum", addr(0xb000 + i)));
    for (const t of dead) w.enqueue({ chain: "ethereum", address: t });
    for (let n = 0; n < MAX_QUEUE * MAX_ATTEMPTS; n++) {
      await w.step();
      app.store.db.prepare("UPDATE liquidity_due SET not_before = 0").run();
    }
    expect(w.pending()).toBe(0);
    const rows = (app.store.db.prepare("SELECT COUNT(*) n FROM liquidity_due").get() as { n: number }).n;
    expect(rows).toBeLessThanOrEqual(MAX_QUEUE / 2);
    expect(w.enqueue({ chain: "ethereum", address: token("ethereum", addr(0xc000)) }, { priority: PRIORITY.buySoon })).toBe("queued");
  });

  it("a full queue of waiting tokens gives a place to one about to be bought, never to a look", () => {
    const w = watch(assessing(() => new Error("not measured here")));
    const all = Array.from({ length: MAX_QUEUE }, (_, i) => token("ethereum", addr(0xd000 + i)));
    for (const t of all) w.enqueue({ chain: "ethereum", address: t }, { priority: PRIORITY.basket });
    expect(w.enqueue({ chain: "ethereum", address: token("ethereum", addr(0xe000)) })).toBe("skipped");
    const soon = token("ethereum", addr(0xe001));
    expect(w.enqueue({ chain: "ethereum", address: soon }, { priority: PRIORITY.buySoon })).toBe("queued");
    expect(w.position("ethereum", soon)).toBe(1);
    expect(w.pending()).toBe(MAX_QUEUE);
    expect(w.isQueued("ethereum", all.at(-1)!)).toBe(false);
    expect(w.isQueued("ethereum", all[0]!)).toBe(true);
  });

  it("a full queue drops a look, never a basket's token, for the token of an enabled strategy", () => {
    const w = watch(assessing(() => new Error("not measured here")));
    const look = token("ethereum", addr(0xf000));
    w.enqueue({ chain: "ethereum", address: look });
    const baskets = Array.from({ length: MAX_QUEUE }, (_, i) => token("ethereum", addr(0xf100 + i)));
    for (const t of baskets) expect(w.enqueue({ chain: "ethereum", address: t }, { priority: PRIORITY.basket })).toBe("queued");
    expect(w.isQueued("ethereum", look)).toBe(false);
    expect(w.enqueue({ chain: "ethereum", address: token("ethereum", addr(0xf999)) }, { priority: PRIORITY.basket })).toBe("skipped");
    for (const t of baskets) expect(w.isQueued("ethereum", t)).toBe(true);
  });

  it("placement calls keep to the looks' limit and push nobody out: neither the open basket's rows nor an enabled strategy's token", async () => {
    const w = watch(assessing(measure));
    const rows = Array.from({ length: MAX_LOOKED - 1 }, (_, i) => ({ chain: "bsc" as const, address: token("bsc", addr(0x5000 + i)) }));
    w.enqueueLook(rows);
    const chains = { enabled: () => true, get: () => ({ estimateSwapFee: async () => 0n }) } as unknown as PlacementDeps["chains"];
    const place = (address: string) =>
      previewPlacement(
        { store: app.store, chains, prices: { valueUsd: async () => 0.01 }, liquidity: w, now: () => clock },
        { chain: "bsc", token: address, buyUsd: 150 },
      );
    for (let i = 0; i < 120; i++) {
      const address = token("bsc", addr(0x6000 + i));
      app.store.setTokenRanks([{ chain: "bsc", address, rank: 100 + i, coingeckoId: `coin-${i}` }]);
      await place(address);
    }
    expect(w.pending()).toBe(MAX_LOOKED);
    for (const r of rows) expect(w.isQueued("bsc", r.address)).toBe(true);
    expect(w.isQueued("bsc", addr(0x6000))).toBe(true);
    expect(w.enqueue({ chain: "ethereum", address: token("ethereum", addr(0x7000)) }, { priority: PRIORITY.basket })).toBe("queued");
  });

  it("a venue that answered nothing at any size is a failure, and the last good measurement stays", async () => {
    const t = token("ethereum", addr(33));
    const good = tradability("ethereum", t, ago(13), "TRADABLE", [10, 100]);
    app.store.setKv(`tradability:ethereum:${t}`, good);
    const outage = assessing((i) => tradability(i.chain, i.token, clock, "PROVIDER_UNAVAILABLE", i.sizesUsd));
    const w = watch(outage);
    w.enqueue({ chain: "ethereum", address: t });
    expect(await w.step()).toBe(BACKOFF_BASE_MS);
    expect(lastTradability(app.store, "ethereum", t)).toEqual(good);
    expect(w.isQueued("ethereum", t)).toBe(true);

    // Never measured before: the outage leaves nothing behind (not a reading of "no liquidity").
    const fresh = token("ethereum", addr(34));
    w.enqueue({ chain: "ethereum", address: fresh });
    clock = new Date(clock.getTime() + BACKOFF_MAX_MS);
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

  it("a token that left the catalog is dropped without a pause", async () => {
    const t = token("ethereum", addr(35));
    const w = watch(assessing(() => new NotInCatalogError(t)));
    w.enqueue({ chain: "ethereum", address: t });
    expect(await w.step()).toBe(0);
    expect(w.pending()).toBe(0);
  });
});

describe("a restart", () => {
  it("keeps the queue, its order, a retry's missing sizes and a cooldown", async () => {
    const [a, b] = [0x760, 0x761].map((n) => token("ethereum", addr(n)));
    const first = watch(assessing(measure));
    first.enqueue({ chain: "ethereum", address: a!, buyUsd: 250 });
    first.enqueue({ chain: "ethereum", address: b! }, { priority: PRIORITY.buySoon });
    app.stop();
    app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
    const assess = assessing(measure);
    const again = watch(assess);
    expect(again.pending()).toBe(2);
    expect(again.position("ethereum", b!)).toBe(1);
    await again.step();
    await again.step();
    expect(assess.mock.calls.map((c) => [c[0].token, c[0].sizesUsd.includes(250)])).toEqual([
      [b, false],
      [a, true],
    ]);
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

  it("queues the items of enabled strategies' baskets and their alternatives, at the baskets' priority, and nothing else", async () => {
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
    // No batch is scheduled soon (it buys per deposit): an on-demand run queues none of them.
    expect(w.queueBaskets({ dueOnly: true })).toBe(0);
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

describe("why a token isn't measured yet", () => {
  it("names the day's budget with when it opens again, and nothing for an ordinary place in the queue", () => {
    const t = token("ethereum", addr(0x71));
    const budget = new MeasureBudget(app.store, { jupiterKeyed: () => false });
    const w = watch(assessing(measure), { budget });
    w.enqueueLook([{ chain: "ethereum", address: t }]);
    expect(w.waitOf("ethereum", t)).toBeNull();
    budget.spend("evm", MEASURE_BUDGET.evm.perDay * LOOKED_SHARE, clock.getTime());
    const midnight = `${new Date(clock.getTime() + 86_400_000).toISOString().slice(0, 10)}T00:00:00.000Z`;
    expect(w.waitOf("ethereum", t)).toEqual({ why: "budget", until: midnight });
  });

  it("names a try that failed, then the cool-down, each with the next try", async () => {
    const t = token("ethereum", addr(0x72));
    const w = watch(assessing(() => new Error("down")));
    w.enqueueLook([{ chain: "ethereum", address: t }]);
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      const pause = await w.step();
      const until = new Date(clock.getTime() + (i < MAX_ATTEMPTS - 1 ? pause : COOLDOWN_BASE_MS)).toISOString();
      expect(w.waitOf("ethereum", t)).toEqual({ why: i < MAX_ATTEMPTS - 1 ? "retry" : "cooldown", until });
      clock = new Date(clock.getTime() + pause);
    }
  });

  it("names the buys it gives way to, and a queue with no room", () => {
    const tokens = Array.from({ length: MAX_LOOKED + 1 }, (_, i) => token("ethereum", addr(0x7300 + i)));
    const w = watch(assessing(measure));
    w.enqueueLook(tokens.map((address) => ({ chain: "ethereum" as const, address })));
    expect(w.waitOf("ethereum", tokens.at(-1)!)).toEqual({ why: "queue_full", until: null });
    buys = true;
    expect(w.waitOf("ethereum", tokens[0]!)).toEqual({ why: "buys", until: null });
  });

  it("a buy nobody has started for ten minutes (the emergency stop, a held wallet) doesn't hold the measuring", () => {
    const { store } = app;
    store.insertWallet({ id: "w", chain: "mock", address: "0xabc", label: "w", role: "deposit", secret: null });
    // As the planner stores a fresh buy: no time of a next try yet.
    const row = store.insertExecution({
      kind: "auto_buy",
      mode: "paper",
      status: "pending",
      chain: "mock",
      walletId: "w",
      depositId: null,
      strategyId: null,
      parentId: null,
      assetIn: "0x01",
      assetOut: "0x02",
      amountIn: "1",
      toAddress: null,
      params: {},
    })!;
    const minutesAgo = (m: number) => Date.now() - m * 60_000;
    const touched = (m: number) => store.db.prepare("UPDATE executions SET updated_at = ? WHERE id = ?").run(new Date(minutesAgo(m)).toISOString(), row.id);
    expect(row.nextAttemptAt).toBe(0);
    expect(buysDue(store)).toBe(true);
    touched(11);
    expect(buysDue(store)).toBe(false);
    // A retry that has just come due was last written when it was put off.
    store.updateExecution(row.id, { nextAttemptAt: minutesAgo(1) });
    touched(30);
    expect(buysDue(store)).toBe(true);
    store.updateExecution(row.id, { nextAttemptAt: Date.now() + 60_000 });
    expect(buysDue(store)).toBe(false);
  });
});
