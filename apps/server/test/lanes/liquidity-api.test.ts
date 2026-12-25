import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_BASKET_ITEMS, LIQUIDITY_LADDER_USD, type LiquidityAnswer, type Placement, type Tradability } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import { type App, createApp } from "../../src/app.ts";
import { MOCK_TOKENS } from "../../src/chains/mock/driver.ts";
import { loadConfig } from "../../src/config.ts";
import { MAX_ATTEMPTS } from "../../src/engine/liquidity-watch.ts";

// The simulator is the one chain this server runs: its watch is switched on (`simulator`) for these tests, and the measurement is
// the real assessTradability against the simulator's pools.

const [, mBTC, mETH] = MOCK_TOKENS.map((t) => t.address) as [string, string, string];
let dir: string;
let app: App;
let server: FastifyInstance;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-liquidity-api-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }), { liquidity: { simulator: true } });
  server = await buildServer(app);
  await app.catalog.ensure("mock", mBTC);
  await app.catalog.ensure("mock", mETH);
});
afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function post(body: unknown, headers: Record<string, string> = {}, url = "/api/liquidity") {
  const res = await server.inject({ method: "POST", url, payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as never };
}
const liquidity = async (body: unknown, headers: Record<string, string> = {}) => {
  const res = await post(body, headers);
  return { status: res.status, body: res.body as LiquidityAnswer };
};

describe("POST /api/liquidity", () => {
  it("answers with a profile per token, queues the unmeasured ones and says how many wait; a read key may ask", async () => {
    const key = await server.inject({ method: "POST", url: "/api/api-keys", payload: { name: "reader", scope: "read" } });
    const headers = { authorization: `Bearer ${(key.json() as { secret: string }).secret}` };
    app.store.setTokenMarket("mock", mBTC, {
      priceUsd: 97_000,
      liquidityUsd: 2_000_000,
      volume24hUsd: 150_000,
      fdvUsd: null,
      marketCapUsd: null,
      priceChange24hPct: null,
      pairCreatedAt: null,
      topPairUrl: null,
      updatedAt: new Date().toISOString(),
      poolsUsd: 1_800_000,
      poolCount: 3,
    });

    const res = await liquidity({ tokens: [{ chain: "mock", address: mBTC, buyUsd: 50 }] }, headers);
    expect(res.status).toBe(200);
    expect(res.body.pending).toBe(1);
    expect(res.body.profiles).toHaveLength(1);
    expect(res.body.profiles[0]).toMatchObject({
      chain: "mock",
      token: mBTC,
      grade: "unknown",
      checkedAt: null,
      steps: [],
      buyUsd: 50,
      poolsUsd: 1_800_000, // the sum of stablecoin and major pools, not the deepest one
      volume24hUsd: 150_000,
      queued: true,
    });

    // Asking again doesn't queue it twice. Without pools data the deepest pool stands in; check: false only reads.
    app.store.setTokenMarket("mock", mETH, {
      priceUsd: 3_600,
      liquidityUsd: 2_000_000,
      volume24hUsd: null,
      fdvUsd: null,
      marketCapUsd: null,
      priceChange24hPct: null,
      pairCreatedAt: null,
      topPairUrl: null,
      updatedAt: new Date().toISOString(),
    });
    const again = await liquidity({
      tokens: [
        { chain: "mock", address: mBTC, buyUsd: 50 },
        { chain: "mock", address: mETH },
      ],
      check: false,
    });
    expect(again.body.pending).toBe(1);
    expect(again.body.profiles.map((p) => [p.token, p.queued, p.poolsUsd])).toEqual([
      [mBTC, true, 1_800_000],
      [mETH, false, 2_000_000],
    ]);
    expect(again.body.profiles.map((p) => p.position)).toEqual([1, null]);
  });

  it("an open dialog that keeps looking never brings back a token the queue gave up on", async () => {
    app.chains.mock.quote = async () => {
      throw new Error("fetch failed: ECONNRESET");
    };
    await liquidity({ tokens: [{ chain: "mock", address: mBTC }] });
    for (let n = 0; n < MAX_ATTEMPTS; n++) {
      // Each retry waits out its backoff: move the queue's own clock past it.
      app.store.db.prepare("UPDATE liquidity_due SET not_before = 0").run();
      await app.liquidity.step();
    }
    expect(app.liquidity.isQueued("mock", mBTC)).toBe(false);
    // The first look of a new dialog asks to measure; the polls after it only read. Neither queues it while it cools down.
    for (const check of [true, false, false])
      expect((await liquidity({ tokens: [{ chain: "mock", address: mBTC }], check })).body.profiles[0]).toMatchObject({ queued: false, position: null });
    expect(app.liquidity.pending()).toBe(0);
  });

  it("once the queue has measured a token, the profile is built from its quotes at the ladder and the buy's own size", async () => {
    await liquidity({ tokens: [{ chain: "mock", address: mBTC, buyUsd: 50 }] });
    await app.liquidity.step();

    const res = await liquidity({ tokens: [{ chain: "mock", address: mBTC, buyUsd: 50 }] });
    const p = res.body.profiles[0]!;
    expect(res.body.pending).toBe(0);
    expect(p.queued).toBe(false);
    expect(p.checkedAt).not.toBeNull();
    expect(p.steps.map((s) => s.usd)).toEqual([...LIQUIDITY_LADDER_USD, 50].sort((a, b) => a - b));
    expect(p.testedUpToUsd).toBe(10_000);
    expect(p.grade).not.toBe("unknown");
    // Measured lately: asking again queues nothing.
    expect((await liquidity({ tokens: [{ chain: "mock", address: mBTC }] })).body.pending).toBe(0);
  });

  it("answers the tokens it knows and names the one outside the catalog", async () => {
    const stranger = { chain: "mock", address: "0x00000000000000000000000000000000000000ff" };
    const { body } = await liquidity({ tokens: [{ chain: "mock", address: mBTC }, stranger] });
    expect(body.profiles.map((p) => p.token)).toEqual([mBTC.toLowerCase()]);
    expect(body.unknown).toEqual([stranger]);
  });

  it("refuses a request that names only tokens outside the catalog (404) and queues nothing from it", async () => {
    const res = await post({ tokens: [{ chain: "mock", address: "0x00000000000000000000000000000000000000ff" }] });
    expect(res.status).toBe(404);
    expect((res.body as { error: string }).error).toBe("not_in_catalog");
    expect(app.liquidity.pending()).toBe(0);
  });

  it("refuses a malformed request: no tokens, too many, an extra key", async () => {
    expect((await post({ tokens: [] })).status).toBe(400);
    expect((await post({ tokens: Array.from({ length: MAX_BASKET_ITEMS + 1 }, () => ({ chain: "mock", address: mBTC })) })).status).toBe(400);
    expect((await post({ tokens: [{ chain: "mock", address: mBTC }], force: true })).status).toBe(400);
  });

  it("is rate-limited", async () => {
    const body = { tokens: [{ chain: "mock", address: mBTC }], check: false };
    const statuses: number[] = [];
    for (let n = 0; n < 61; n++) statuses.push((await post(body)).status);
    expect(statuses.slice(0, 60).every((s) => s === 200)).toBe(true);
    expect(statuses[60]).toBe(429);
  });
});

describe("placement and the queue", () => {
  const quote = (at: Date, usd = 100): Tradability => ({
    chain: "mock",
    token: mBTC,
    symbol: "mBTC",
    quoteAsset: "usdc",
    checkedAt: at.toISOString(),
    sizes: [
      {
        usd,
        amountIn: "1",
        status: "TRADABLE",
        reason: null,
        buy: { source: "jupiter-metis", router: null, executable: true, amountOut: "1", priceImpactBps: 5, error: null },
        sell: null,
        alternatives: [],
        roundTripCostPct: 0.1,
        referenceDeviationPct: null,
      },
    ],
    maxTradableUsd: usd,
    status: "TRADABLE",
  });
  const placement = async () => (await post({ chain: "mock", token: mBTC, buyUsd: 50 }, {}, "/api/assets/placement")).body as Placement;
  const market = (poolsUsd?: number) => ({
    priceUsd: 97_000,
    liquidityUsd: 2_000_000,
    volume24hUsd: null,
    fdvUsd: null,
    marketCapUsd: null,
    priceChange24hPct: null,
    pairCreatedAt: null,
    topPairUrl: null,
    updatedAt: new Date().toISOString(),
    ...(poolsUsd === undefined ? {} : { poolsUsd, poolCount: 2 }),
  });

  /** On CoinGecko's ranks: a vouched token, which placement rule 1 accepts. */
  const vouch = (address: string) => app.store.db.prepare("UPDATE tokens SET mcap_rank = 1 WHERE chain = 'mock' AND address = ?").run(address);

  it("measures only its two best options, however many issuers there are", async () => {
    const issuers = ["xstocks", "ondo", "bstocks"] as const;
    const addresses = issuers.map((provider, i) => {
      const address = `0x${(0x9900 + i).toString(16).padStart(40, "0")}`;
      app.store.upsertTokenSeed({
        chain: "mock",
        address,
        symbol: `ZZZ${i}`,
        name: "Zed",
        decimals: 18,
        logoUrl: null,
        source: "test",
        verified: true,
        tags: [],
      });
      app.store.setTokenStock("mock", address, {
        provider,
        ticker: "ZZZ",
        isin: null,
        halted: false,
        multiplier: 1,
        referencePriceUsd: null,
        referenceAt: null,
      });
      return address;
    });
    const res = (await post({ query: "ZZZ", buyUsd: 50 }, {}, "/api/assets/placement")).body as Placement;
    expect(res.options).toHaveLength(3);
    expect(res.notes.join(" ")).toMatch(/2 options are being measured now/);
    expect(app.liquidity.pending()).toBe(2);
    const queued = addresses.filter((a) => app.liquidity.isQueued("mock", a));
    expect(queued).toEqual(res.options.slice(0, 2).map((o) => o.address));
  });

  it("measures no option that breaks a rule: an unverified token is never recommended, so it isn't quoted", async () => {
    expect((await placement()).notes.join(" ")).not.toMatch(/being measured/);
    expect(app.liquidity.pending()).toBe(0);
  });

  it("queues an option that was never quoted, or quoted past its class's age, and says so; never one quoted lately", async () => {
    vouch(mBTC);
    const first = await placement();
    expect(first.notes.join(" ")).toMatch(/1 option is being measured now/);
    expect(app.liquidity.isQueued("mock", mBTC)).toBe(true);
    expect((await placement()).notes.join(" ")).toMatch(/1 option is being measured now/); // already waiting
    expect(app.liquidity.pending()).toBe(1);

    await app.liquidity.step();
    // OK at $100: its class keeps it 12 h.
    app.store.setKv(`tradability:mock:${mBTC}`, quote(new Date(Date.now() - 13 * 3_600_000)));
    expect((await placement()).notes.join(" ")).toMatch(/being measured now/);
    expect(app.liquidity.pending()).toBe(1);

    await app.liquidity.step();
    app.store.setKv(`tradability:mock:${mBTC}`, quote(new Date(Date.now() - 60_000)));
    const lately = await placement();
    expect(lately.notes.join(" ")).not.toMatch(/being measured/);
    expect(app.liquidity.pending()).toBe(0);
  });

  it("gives the rules the sum of stablecoin and major pools, not the deepest pool: a deep pool against a meme coin is not trust", async () => {
    app.store.setKv(`tradability:mock:${mBTC}`, quote(new Date(Date.now() - 60_000)));
    app.store.setTokenMarket("mock", mBTC, market(10_000));
    const liquidityCheck = async () => (await placement()).options[0]!.checks.find((c) => c.code === "liquidity")!;
    expect(await liquidityCheck()).toMatchObject({ ok: false });
    expect((await liquidityCheck()).text).toMatch(/pools \$10\.00|pools \$10k/);

    app.store.setTokenMarket("mock", mBTC, market(900_000));
    expect(await liquidityCheck()).toMatchObject({ ok: true });
    // Pools not read yet: the deepest pool stands in, as before.
    app.store.setTokenMarket("mock", mBTC, market());
    expect(await liquidityCheck()).toMatchObject({ ok: true });
  });
});
