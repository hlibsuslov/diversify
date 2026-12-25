import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Basket,
  BasketCheck,
  type BasketCheckInput,
  type BasketItem,
  CASH,
  type ChainKey,
  type MarketQuote,
  MAX_BASKET_ITEMS,
  NATIVE,
  type PriceStatus,
  type StockProvider,
} from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../src/api/http.ts";
import { type App, createApp } from "../src/app.ts";
import { MOCK_TOKENS, registerMockToken } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { assessTradability } from "../src/engine/tradability.ts";

/**
 * POST /api/baskets/check: the rules of saving without saving. What it says saves must save, as the same basket with the same unverified
 * tokens; what it refuses, saving refuses with the same code. It writes nothing, whoever asks.
 */

const [, mBTC, mETH, mDOGE] = MOCK_TOKENS.map((t) => t.address) as [string, string, string, string];
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
/** On the simulator's chain, and not in the catalog. */
const NEW = addr(0xbeef);
/** A known copy of PAX Gold (lookalikes.ts). */
const FAKE_GOLD = "0x0998a022abbd69f026ee0af5361f0888c21e5709";
type Refused = { error: string; message: string; candidates?: { kind: string }[] };

let dir: string;
let app: App;
let server: FastifyInstance;
beforeEach(async () => {
  registerMockToken({ address: NEW, symbol: "NEWT", name: "New Token", decimals: 18, priceUsd: 2 });
  dir = mkdtempSync(join(tmpdir(), "diversify-check-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock,ethereum,bsc", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  for (const chain of ["ethereum", "bsc"] as const) {
    const driver = app.chains.get(chain);
    vi.spyOn(driver, "estimateSwapFee").mockResolvedValue(10n ** 12n);
    driver.estimateApprovalFee = async () => 0n;
    vi.spyOn(driver, "getTokenMeta").mockImplementation(async (address) => {
      if (address === addr(0xdead)) throw new Error("no contract at this address, asked https://rpc.example/secret-key");
      return { address, symbol: "RAW", name: "Raw token", decimals: 18 };
    });
  }
});
afterEach(async () => {
  await server.close();
  app.stop();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

async function post<T>(url: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method: "POST", url, payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}
async function check(body: Partial<BasketCheckInput> & Pick<BasketCheckInput, "items">, headers?: Record<string, string>): Promise<BasketCheck> {
  const res = await post<BasketCheck>("/api/baskets/check", { chain: "mock", amountUsd: 100, ...body }, headers);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return BasketCheck.parse(res.body);
}
const save = (basket: { chain: ChainKey; items: BasketItem[] }) => post<Basket & Refused>("/api/baskets", { name: "Mix", ...basket });

function seed(chain: ChainKey, address: string, symbol: string, stock?: { provider: StockProvider; ticker: string; halted?: boolean; country?: string }) {
  app.store.upsertTokenSeed({ chain, address, symbol, name: symbol, decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] });
  if (!stock) return;
  const { provider, ticker, halted = false, country = "US" } = stock;
  const listing = { country, mic: null };
  app.store.setTokenStock(chain, address, { provider, ticker, isin: null, listing, halted, multiplier: 1, referencePriceUsd: null, referenceAt: null });
}
const quote = (marketCapUsd: number | null, over: Partial<MarketQuote> = {}): MarketQuote => ({
  priceUsd: 1,
  marketCapUsd,
  volume24hUsd: null,
  change24hPct: null,
  scope: "asset",
  source: "coingecko",
  asOf: new Date().toISOString(),
  ...over,
});
async function setCap(address: string, q: MarketQuote) {
  await app.catalog.ensure("mock", address);
  app.store.setTokenQuotes([{ chain: "mock", address, quote: q }]);
}
/** Makes a simulator token one the placement rules may recommend, once a source ranks it: pools and fresh quotes. */
async function trust(address: string) {
  await app.catalog.ensure("mock", address);
  app.store.setTokenMarket("mock", address, {
    priceUsd: 1,
    liquidityUsd: 5_000_000,
    volume24hUsd: null,
    fdvUsd: null,
    marketCapUsd: 5,
    priceChange24hPct: null,
    pairCreatedAt: null,
    topPairUrl: null,
    updatedAt: new Date().toISOString(),
    priceCheck: { status: "confirmed" satisfies PriceStatus, by: ["coingecko"], seenUsd: null },
  });
  await assessTradability(app, { chain: "mock", token: address, sizesUsd: [10, 100, 1000] });
}
/** Every row of the data file, but for when a key was last used. */
function everything(): string {
  const tables = app.store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[];
  return JSON.stringify(
    tables.map(({ name }) => [name, app.store.db.prepare(`SELECT * FROM "${name}"`).all()]),
    (k, v) => (k === "last_used_at" ? null : v),
  );
}

describe("what passes the check saves, and only that", () => {
  const manual = (...items: [string, number, Partial<BasketItem>?][]): BasketItem[] => items.map(([token, weightBps, more]) => ({ token, weightBps, ...more }));
  const cases: [string, BasketItem[], string | null][] = [
    ["two tokens", manual([mBTC, 6000], [mETH, 4000]), null],
    ["an address in capitals, and a stablecoin share", manual([mBTC.toUpperCase().replace("0X", "0x"), 9000], [CASH, 1000]), null],
    ["a token nobody read yet", manual([NEW, 5000], [mBTC, 5000]), null],
    ["another chain, with an unverified token", manual([mBTC, 5000], [addr(7), 5000, { chain: "ethereum" }]), null],
    ["alternatives", manual([mBTC, 5000, { alternatives: [mDOGE, NEW] }], [mETH, 5000]), null],
    ["an alternative nobody read yet, on another chain", manual([addr(8), 10_000, { chain: "bsc", alternatives: [addr(9)] }]), null],
    ["a verified share and its other issuer", manual([addr(50), 10_000, { alternatives: [addr(51)] }]), null],
    ["weights short of 100%", manual([mBTC, 6000], [mETH, 3000]), "bad_request"],
    ["a token twice", manual([mBTC, 6000], [mBTC, 4000]), "bad_request"],
    ["a token twice, once with the basket's chain named", manual([mBTC, 6000], [mBTC, 4000, { chain: "mock" }]), "bad_token"],
    ["a stablecoin share with a chain", manual([mBTC, 6000], [CASH, 4000, { chain: "mock" }]), "bad_request"],
    ["the chain's own coin", manual([mBTC, 6000], [addr(0).slice(0, 10) + NATIVE.padEnd(32, "x"), 4000]), "bad_token"],
    ["no address", manual([mBTC, 6000], ["not-an-address-at-all", 4000]), "bad_token"],
    ["a token that can't be read", manual([mBTC, 6000], [addr(0xdead), 4000, { chain: "ethereum" }]), "bad_token"],
    ["a chain that is off", manual([mBTC, 6000], ["So11111111111111111111111111111111111111112", 4000, { chain: "solana" }]), "chain_disabled"],
    ["a known copy", manual([mBTC, 6000], [FAKE_GOLD, 4000, { chain: "ethereum" }]), "lookalike"],
    ["a known copy as an alternative", manual([addr(7), 10_000, { chain: "ethereum", alternatives: [FAKE_GOLD] }]), "lookalike"],
    ["a share listed abroad", manual([mBTC, 6000], [addr(52), 4000]), "foreign_listing"],
    ["an alternative of another share", manual([addr(50), 10_000, { alternatives: [addr(53)] }]), "other_share"],
    ["two faults: the first is named", manual([FAKE_GOLD, 6000, { chain: "ethereum" }], [addr(52), 4000]), "lookalike"],
    ["a fault of the weights before a fault of a token", manual([mBTC, 6000], [addr(52), 3000]), "bad_request"],
  ];

  it.each(cases)("%s", async (_, items, refused) => {
    seed("mock", addr(50), "NVDAx", { provider: "xstocks", ticker: "NVDA" });
    seed("mock", addr(51), "NVDAon", { provider: "ondo", ticker: "NVDA" });
    seed("mock", addr(52), "AI.FRx", { provider: "xstocks", ticker: "AI.FR", country: "FR" });
    seed("mock", addr(53), "TSLAx", { provider: "xstocks", ticker: "TSLA" });
    const before = everything();
    const checked = await check({ items });
    expect(everything()).toBe(before);
    const raw = await save({ chain: "mock", items });
    expect(checked.refusal?.code ?? null).toBe(refused);
    expect(checked.saves).toBe(refused === null);
    expect(checked.items).toHaveLength(items.length);
    if (refused !== null) {
      expect(raw).toMatchObject({ status: 400, body: { error: refused } });
      expect(raw.body.message).toContain(checked.refusal!.message.split("; ")[0]);
      expect(checked.basket).toBeNull();
      return;
    }
    expect(raw.status).toBe(200);
    expect(checked.basket).toEqual({ chain: raw.body.chain, items: raw.body.items });
    expect(checked.unverified).toEqual(raw.body.unverified ?? []);
    // The basket of the answer is itself what to post.
    expect((await save(checked.basket!)).body.items).toEqual(checked.basket!.items);
  });

  it("names the unverified tokens that saving would name", async () => {
    const checked = await check({ items: [{ token: addr(7), weightBps: 10_000, chain: "ethereum", alternatives: [addr(8)] }] });
    expect(checked.unverified.map((u) => u.token)).toEqual([addr(7), addr(8)]);
    expect(checked.items[0]).toMatchObject({ symbol: "RAW", verified: false, placement: { state: "fails", best: null } });
  });

  it("doesn't pass an endpoint's address on, in the check or in the save", async () => {
    const items = [{ token: addr(0xdead), weightBps: 10_000, chain: "ethereum" as const }];
    const checked = await check({ items });
    expect(JSON.stringify(checked)).toMatch(/no contract at this address/);
    expect(JSON.stringify([checked, (await save({ chain: "mock", items })).body])).not.toMatch(/secret-key/);
  });
});

describe("weights", () => {
  const three = [{ token: mBTC }, { token: mETH }, { token: mDOGE }];
  const weightsOf = (c: BasketCheck) => c.basket?.items.map((i) => i.weightBps);

  it("equal, with a stablecoin share: a basket that saves", async () => {
    const c = await check({ items: three, weights: { mode: "equal", cashBps: 1000 } });
    expect(c.basket?.items).toEqual([...three.map((i) => ({ ...i, weightBps: 3000 })), { token: CASH, weightBps: 1000 }]);
    expect(c.items.map((i) => i.buyUsd)).toEqual([30, 30, 30]);
    expect((await save(c.basket!)).status).toBe(200);
  });

  it("market_cap, by the asset's cap, with a cap and a floor", async () => {
    await setCap(mBTC, quote(2_000_000_000_000));
    await setCap(mETH, quote(400_000_000_000));
    await setCap(mDOGE, quote(20_000_000_000));
    const c = await check({ items: three, weights: { mode: "market_cap", capBps: 5000, floorBps: 500 } });
    expect(weightsOf(c)).toEqual([5000, 4500, 500]);
    expect(c.items[0]?.marketCap).toMatchObject({ usd: 2_000_000_000_000, source: "coingecko", reason: null });
    expect((await save(c.basket!)).status).toBe(200);
  });

  it("market_cap with a cap nobody knows is refused with the reason: no zero, no guess", async () => {
    await setCap(mBTC, quote(2_000_000_000_000));
    await setCap(mETH, quote(5, { scope: "token" }));
    seed("mock", addr(50), "NVDAx", { provider: "xstocks", ticker: "NVDA" });
    await setCap(addr(50), quote(null, { source: "xstocks", marketCapMissing: "off" }));
    await setCap(mDOGE, quote(20_000_000_000, { asOf: "2026-01-01T00:00:00.000Z" }));
    seed("mock", addr(54), "SPYx", { provider: "xstocks", ticker: "SPY" });
    const c = await check({ items: [...three, { token: addr(50) }, { token: addr(54) }], weights: { mode: "market_cap" } });
    expect(c).toMatchObject({ saves: false, basket: null, refusal: { code: "market_cap_unknown" } });
    expect(c.items.map((i) => [i.weightBps, i.buyUsd])).toEqual(c.items.map(() => [null, null]));
    expect(c.items.map((i) => i.marketCap?.usd)).toEqual([2_000_000_000_000, null, null, null, null]);
    expect(c.items.slice(1).map((i) => i.marketCap?.reason)).toEqual([
      "No source has given one",
      "The last one read is over a week old",
      expect.stringMatching(/SEC EDGAR/),
      expect.stringMatching(/fund/),
    ]);
  });

  it("manual weights are taken as they are, and as proportions once a limit is given", async () => {
    const items = [
      { token: mBTC, weightBps: 6000 },
      { token: mETH, weightBps: 2000 },
    ];
    expect((await check({ items })).refusal?.message).toMatch(/100%/);
    expect(weightsOf(await check({ items, weights: { cashBps: 2000 } }))).toEqual([6000, 2000, 2000]);
    expect(weightsOf(await check({ items, weights: { capBps: 6500 } }))).toEqual([6500, 3500]);
  });

  it("limits no weights can keep are refused in words", async () => {
    const c = await check({ items: three, weights: { mode: "equal", capBps: 2000 } });
    expect(c.refusal).toMatchObject({ code: "weights_impossible", message: expect.stringMatching(/3 tokens at most 20% each/) });
  });

  it.each([
    ["a weight with a mode that works them out", { items: [{ token: mBTC, weightBps: 1 }], weights: { mode: "equal" } }],
    ["no weight with manual", { items: [{ token: mBTC }] }],
    ["a stablecoin item beside cashBps", { items: [{ token: CASH, weightBps: 1 }], weights: { cashBps: 1 } }],
    ["both an asset and a token", { items: [{ token: mBTC, asset: "BTC", weightBps: 1 }] }],
    ["neither", { items: [{ weightBps: 1 }] }],
    ["a chain for an asset", { items: [{ asset: "BTC", chain: "bsc", weightBps: 1 }] }],
    ["the mode that waits for price history", { items: [{ token: mBTC }], weights: { mode: "inverse_volatility" } }],
    ["more items than a basket holds", { items: Array.from({ length: MAX_BASKET_ITEMS + 1 }, (_, i) => ({ token: addr(100 + i), weightBps: 1 })) }],
    ["no amount", { items: [{ token: mBTC, weightBps: 10_000 }], amountUsd: undefined }],
  ])("a malformed request answers 400: %s", async (_, body) => {
    expect((await post("/api/baskets/check", { chain: "mock", amountUsd: 100, ...body })).status).toBe(400);
  });
});

describe("assets by ticker", () => {
  it("takes the token the placement rules rank first, and says why", async () => {
    await trust(mBTC);
    await trust(mETH);
    app.store.setTokenRanks([
      { chain: "mock", address: mBTC, rank: 1, coingeckoId: "bitcoin" },
      { chain: "mock", address: mETH, rank: 2, coingeckoId: "ethereum" },
    ]);
    const c = await check({ items: [{ asset: "mbtc" }, { asset: "mETH" }], weights: { mode: "equal" } });
    expect(c.refusal).toBeNull();
    expect(c.basket?.items.map((i) => i.token)).toEqual([mBTC, mETH]);
    expect(c.items[0]).toMatchObject({
      asked: "mbtc",
      kind: "crypto",
      placement: { state: "best", reason: expect.stringMatching(/passes every rule/), best: { token: mBTC } },
      price: { status: "confirmed", reason: null },
      halted: null,
      hold: null,
      verified: true,
    });
    expect(["deep", "ok", "thin"]).toContain(c.items[0]?.liquidity?.grade);
    expect((await save(c.basket!)).status).toBe(200);
  });

  it("names no token when none passes every rule: nothing to save, and the reason", async () => {
    seed("mock", addr(50), "NVDAx", { provider: "xstocks", ticker: "NVDA", halted: true });
    const c = await check({ items: [{ asset: "NVDA", weightBps: 10_000 }] });
    expect(c).toMatchObject({
      saves: false,
      basket: null,
      refusal: { code: "no_placement", message: expect.stringMatching(/NVDA can be named: .*Nearest: NVDAx/) },
    });
    expect(c.items[0]).toMatchObject({ token: null, chain: null, underlying: "NVDA", placement: { state: null, best: null }, liquidity: null, price: null });
    // Named by its address it may be saved, and the check says what the rules hold against it.
    const named = await check({ items: [{ token: addr(50), weightBps: 10_000 }] });
    expect(named).toMatchObject({
      saves: true,
      items: [{ halted: true, placement: { state: "fails" }, liquidity: { grade: "unknown", reason: "It was never measured" } }],
    });
    expect(named.items[0]?.price).toEqual({ status: null, reason: "Its DEX price was not checked yet", usd: null });
  });

  it("a ticker nobody has leaves the others their answer", async () => {
    const c = await check({
      items: [
        { asset: "NOPE", weightBps: 5000 },
        { token: mBTC, weightBps: 5000 },
      ],
    });
    expect(c).toMatchObject({
      saves: false,
      basket: null,
      refusal: { code: "not_found" },
      items: [{ token: null, reason: expect.stringMatching(/NOPE/) }, { symbol: "mBTC" }],
    });
  });

  it("an ambiguous one answers 409 with the choices; the kind decides", async () => {
    seed("ethereum", addr(60), "SUIx", { provider: "xstocks", ticker: "SUI" });
    seed("bsc", addr(61), "SUI");
    app.store.setTokenRanks([{ chain: "bsc", address: addr(61), rank: 20, coingeckoId: "sui" }]);
    const body = (kind?: string) => ({ chain: "mock", amountUsd: 100, items: [{ asset: "SUI", kind, weightBps: 10_000 }] });
    const res = await post<Refused>("/api/baskets/check", body());
    expect(res).toMatchObject({ status: 409, body: { error: "ambiguous" } });
    expect(res.body.candidates?.map((c) => c.kind).sort()).toEqual(["crypto", "stock"]);
    expect((await post<BasketCheck>("/api/baskets/check", body("crypto"))).body.items[0]).toMatchObject({ kind: "crypto", underlying: "SUI" });
  });
});

describe("a read key", () => {
  const readKey = async () => {
    const key = await post<{ secret: string }>("/api/api-keys", { name: "reader", scope: "read" });
    return { authorization: `Bearer ${key.body.secret}` };
  };

  it("may check, and changes nothing: no row, no measurement, no event", async () => {
    const headers = await readKey();
    const look = vi.spyOn(app.liquidity, "enqueueSpare");
    const items = [
      { token: NEW, weightBps: 5000 },
      { token: addr(7), chain: "ethereum" as const, weightBps: 4000 },
      { asset: "mBTC", weightBps: 1000 },
    ];
    await check({ items }, headers);
    const before = everything();
    await check({ items }, headers);
    expect(everything()).toBe(before);
    expect(app.store.getToken("mock", NEW)).toBeNull();
    expect(app.store.getToken("ethereum", addr(7))).toBeNull();
    expect(look).not.toHaveBeenCalled();
    expect((await post("/api/baskets", { name: "Mix", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] }, headers)).status).toBe(403);
  });

  it("can't make one check read more than ten unknown tokens on their chains", async () => {
    const meta = vi.spyOn(app.chains.get("ethereum"), "getTokenMeta");
    const some = (n: number) => Array.from({ length: n }, (_, i) => ({ token: addr(200 + i), chain: "ethereum" as const }));
    const refused = await post<Refused>("/api/baskets/check", { chain: "mock", amountUsd: 100, items: some(11), weights: { mode: "equal" } }, await readKey());
    expect(refused).toMatchObject({ status: 400, body: { error: "too_many_unknown" } });
    expect(meta).not.toHaveBeenCalled();
    expect((await check({ items: some(10), weights: { mode: "equal" } })).saves).toBe(true);
    // Each is read once, whatever asks about it.
    meta.mockClear();
    await check({ items: some(3), weights: { mode: "equal" } });
    expect(meta).toHaveBeenCalledTimes(3);
  });
});

it("a token looked at is the token that would be stored", async () => {
  const looked = await app.catalog.look("mock", NEW);
  expect(app.store.getToken("mock", NEW)).toBeNull();
  expect({ ...(await app.catalog.ensure("mock", NEW)), updatedAt: "" }).toEqual({ ...looked, updatedAt: "" });
});
