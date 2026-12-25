import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fundingPctOf, LANE_RUNNABLE, type LaneRoute, laneRoutes, type Placement, type StockProvider } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import { type App, createApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { fundingPcts } from "../../src/engine/placement.ts";

let dir: string;
let app: App;
let server: FastifyInstance;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-placement-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
});
afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
function seed(chain: "ethereum" | "bsc" | "solana", address: string, symbol: string, stock?: { provider: StockProvider; ticker: string }, name = symbol) {
  app.store.upsertTokenSeed({ chain, address, symbol, name, decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] });
  if (stock) app.store.setTokenStock(chain, address, { ...stock, isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null });
}
async function post<T>(body: unknown, headers: Record<string, string> = {}) {
  const res = await server.inject({ method: "POST", url: "/api/assets/placement", payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}

describe("POST /api/assets/placement", () => {
  it("crypto by symbol: starts from the deepest ranked token with that symbol, as before search ranking changed", async () => {
    const liq = (chain: "ethereum" | "bsc", address: string, usd: number) =>
      app.store.setTokenMarket(chain, address, {
        priceUsd: 1,
        liquidityUsd: usd,
        volume24hUsd: null,
        fdvUsd: null,
        marketCapUsd: null,
        priceChange24hPct: null,
        pairCreatedAt: null,
        topPairUrl: null,
        updatedAt: new Date().toISOString(),
      });
    seed("ethereum", addr(20), "LINK");
    seed("bsc", addr(21), "LINK");
    liq("ethereum", addr(20), 1_000_000);
    liq("bsc", addr(21), 9_000_000);
    // Ethereum's ranks higher, BNB Chain's is deeper: the deeper one was, and stays, where the placement starts.
    app.store.setTokenRanks([
      { chain: "ethereum", address: addr(20), rank: 15, coingeckoId: "chainlink" },
      { chain: "bsc", address: addr(21), rank: 400, coingeckoId: "binance-peg-chainlink" },
    ]);
    const res = await post<Placement>({ query: "LINK", buyUsd: 10 });
    expect(res.body.options.map((o) => `${o.symbol}@${o.chain}`)).toEqual(["LINK@bsc"]);
  });

  it("a crypto token on a curated list only is not a verified address (placement rule 1)", async () => {
    seed("bsc", addr(22), "CAKE"); // verified by a list, no CoinGecko match, not pinned
    const res = await post<Placement>({ chain: "bsc", token: addr(22), buyUsd: 10 });
    expect(res.status).toBe(200);
    expect(res.body.options[0]?.checks.find((c) => c.code === "verified")).toMatchObject({ ok: false });
    app.store.setTokenRanks([{ chain: "bsc", address: addr(22), rank: 90, coingeckoId: "pancakeswap-token" }]);
    const ranked = await post<Placement>({ chain: "bsc", token: addr(22), buyUsd: 10 });
    expect(ranked.body.options[0]?.checks.find((c) => c.code === "verified")).toMatchObject({ ok: true });
  });

  it("a coin's symbol wins over a company whose name contains it; a company's name still finds its share", async () => {
    seed("ethereum", addr(30), "OLEDx", { provider: "xstocks", ticker: "OLED" }, "Universal Display xStock");
    seed("ethereum", addr(31), "UNI");
    app.store.setTokenRanks([{ chain: "ethereum", address: addr(31), rank: 29, coingeckoId: "uniswap" }]);
    expect((await post<Placement>({ query: "UNI", buyUsd: 10 })).body).toMatchObject({ kind: "crypto", underlying: "UNI" });
    expect((await post<Placement>({ query: "Universal", buyUsd: 10 })).body).toMatchObject({ kind: "stock", underlying: "OLED" });
  });

  it("an unranked coin called like a company doesn't take its name; with no company it is still found", async () => {
    seed("ethereum", addr(32), "AAPLx", { provider: "xstocks", ticker: "AAPL" }, "Apple xStock");
    seed("bsc", addr(33), "APPLE");
    seed("bsc", addr(34), "PEAR");
    expect((await post<Placement>({ query: "Apple", buyUsd: 10 })).body).toMatchObject({ kind: "stock", underlying: "AAPL" });
    expect((await post<Placement>({ query: "PEAR", buyUsd: 10 })).body).toMatchObject({ kind: "crypto", underlying: "PEAR" });
  });

  it("Binance's peg of LINK on BNB Chain is a bridged copy though its name doesn't say so (placement rule 3)", async () => {
    const LINK_BSC = "0xf8a0bf9cf54bb92f17374d9e9a321e6a111a51bd";
    seed("bsc", LINK_BSC, "LINK");
    app.store.setTokenRanks([{ chain: "bsc", address: LINK_BSC, rank: 16, coingeckoId: "chainlink" }]);
    const res = await post<Placement>({ query: "LINK", buyUsd: 25 });
    expect(res.body.options[0]?.checks.find((c) => c.code === "native")).toMatchObject({ ok: false });
    expect(res.body.options[0]?.native).toBe(false);
  });

  it("lists every issuer's token of a share with its checks, for a read key too", async () => {
    seed("ethereum", addr(1), "NVDAon", { provider: "ondo", ticker: "NVDA" });
    seed("bsc", addr(2), "NVDAx", { provider: "xstocks", ticker: "NVDA" });
    const key = await server.inject({ method: "POST", url: "/api/api-keys", payload: { name: "reader", scope: "read" } });
    const res = await post<Placement>({ query: "NVDA", buyUsd: 50 }, { authorization: `Bearer ${(key.json() as { secret: string }).secret}` });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ kind: "stock", underlying: "NVDA", buyUsd: 50 });
    expect(res.body.options.map((o) => `${o.symbol}@${o.chain}`).sort()).toEqual(["NVDAon@ethereum", "NVDAx@bsc"]);
    // This server runs the simulator only: those chains are off, so nothing is recommended.
    expect(res.body.options.every((o) => !o.recommended && o.checks.some((c) => c.code === "chain" && c.ok === false))).toBe(true);
    expect(res.body.notes.join(" ")).toMatch(/moving it between chains is not counted/);
  });

  it("names an ETF and gold for what they are; gold only by its issuer's address", async () => {
    seed("ethereum", addr(3), "SPYx", { provider: "xstocks", ticker: "SPY" });
    expect((await post<Placement>({ query: "SPY", buyUsd: 10 })).body.kind).toBe("etf");

    expect((await post<{ error: string }>({ query: "gold", buyUsd: 10 })).body.error).toBe("not_in_catalog");
    seed("ethereum", "0x68749665ff8d2d112fa859aa293f07a622782f38", "XAUt");
    seed("bsc", addr(4), "XAUt"); // a token called XAUt somewhere else: not the issuer's
    const gold = await post<Placement>({ query: "gold", buyUsd: 10 });
    expect(gold.body).toMatchObject({ kind: "commodity", underlying: "XAU", name: "Tether Gold" });
    expect(gold.body.options.map((o) => o.address)).toEqual(["0x68749665ff8d2d112fa859aa293f07a622782f38"]);
  });

  it("gold: XAUt is native, the issuer's XAUt0 on BNB is its pinned bridged copy, listed once even when the catalog ties them", async () => {
    const XAUT = "0x68749665ff8d2d112fa859aa293f07a622782f38";
    const XAUT0_BSC = "0x21caef8a43163eea865baee23b9c2e327696a3bf";
    seed("ethereum", XAUT, "XAUt");
    // Not marked verified by the catalog: the pinned address is what proves it.
    app.store.upsertTokenSeed({
      chain: "bsc",
      address: XAUT0_BSC,
      symbol: "XAUt0",
      name: "XAUt0",
      decimals: 6,
      logoUrl: null,
      source: "test",
      verified: false,
      tags: [],
    });
    app.store.setTokenRanks([
      { chain: "ethereum", address: XAUT, rank: 100, coingeckoId: "tether-gold" },
      { chain: "bsc", address: XAUT0_BSC, rank: 101, coingeckoId: "tether-gold" },
    ]);
    expect(app.store.sameAssetElsewhere({ chain: "ethereum", address: XAUT, symbol: "XAUt", stock: null })).toEqual([{ chain: "bsc", address: XAUT0_BSC }]);

    const gold = await post<Placement>({ query: "gold", buyUsd: 10 });
    expect(gold.body.options.map((o) => `${o.symbol}@${o.chain}`).sort()).toEqual(["XAUt0@bsc", "XAUt@ethereum"]);
    const check = (symbol: string, code: string) => gold.body.options.find((o) => o.symbol === symbol)!.checks.find((c) => c.code === code)!;
    expect(check("XAUt", "native").ok).toBe(true);
    expect(check("XAUt0", "native").ok).toBe(false);
    expect(check("XAUt0", "verified").ok).toBe(true);
    expect(gold.body.options.find((o) => o.symbol === "XAUt0")!.issuer).toBe("tether");
  });

  it("a share listed abroad is held back with the reason; the US company with its glued ticker is not touched", async () => {
    seed("ethereum", addr(40), "AIPon", { provider: "ondo", ticker: "AIP" }, "Arteris (Ondo Tokenized)");
    seed("ethereum", addr(41), "AI.FRx", { provider: "xstocks", ticker: "AI.FR" }, "Air Liquide xStock");
    const row = app.store.getToken("ethereum", addr(41))!;
    app.store.setTokenStock("ethereum", addr(41), { ...row.stock!, underlyingIsin: "FR0000120073", listing: { country: "FR", mic: "XPAR" } });
    const us = await post<Placement>({ query: "AIP", buyUsd: 10 });
    expect(us.body.options.map((o) => o.symbol)).toEqual(["AIPon"]);
    const fr = await post<Placement>({ chain: "ethereum", token: addr(41), buyUsd: 10 });
    expect(fr.body.options.map((o) => [o.symbol, o.state, o.why?.code])).toEqual([["AI.FRx", "fails", "foreign_listing"]]);
    expect(fr.body.options[0]!.why!.text).toMatch(/France/);
  });

  it("a foreign share can't be added to a basket; one already there stays through an edit", async () => {
    const save = (method: "POST" | "PUT", url: string, tokens: string[]) =>
      server.inject({
        method,
        url,
        payload: { name: "Mix", chain: "mock", items: tokens.map((token) => ({ token, weightBps: 10_000 / tokens.length })) },
      });
    const [us, fr, fr2] = [addr(50), addr(51), addr(52)];
    for (const [address, symbol, country] of [
      [us, "NVDAx", "US"],
      [fr, "AI.FRx", "FR"],
      [fr2, "ML.FRx", "FR"],
    ] as const) {
      const token = { chain: "mock" as const, address, symbol, name: symbol, decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] };
      app.store.upsertTokenSeed(token);
      app.store.setTokenStock("mock", address, {
        provider: "xstocks",
        ticker: symbol.replace(/x$/, ""),
        isin: null,
        listing: { country, mic: null },
        halted: false,
        multiplier: 1,
        referencePriceUsd: null,
        referenceAt: null,
      });
    }
    const refused = await save("POST", "/api/baskets", [us, fr]);
    expect([refused.statusCode, (refused.json() as { error: string }).error]).toEqual([400, "foreign_listing"]);
    const items = [us, fr].map((token) => ({ token, weightBps: 5_000 }));
    const old = app.store.saveBasket(null, { name: "Old", chain: "mock", items } as never);
    expect((await save("PUT", `/api/baskets/${old.id}`, [us, fr])).statusCode).toBe(200);
    expect((await save("PUT", `/api/baskets/${old.id}`, [us, fr2])).statusCode).toBe(400);
  });

  it("a symbol that is a coin's and a share's is answered with both, never with one of them; the kind decides", async () => {
    seed("ethereum", addr(60), "SUIx", { provider: "xstocks", ticker: "SUI" }, "Sun Communities xStock");
    seed("solana", "11111111111111111111111111111112", "SUI", undefined, "Sui");
    app.store.setTokenRanks([{ chain: "solana", address: "11111111111111111111111111111112", rank: 20, coingeckoId: "sui" }]);
    const both = await post<{ error: string; message: string; candidates: unknown[] }>({ query: "sui", buyUsd: 5 });
    expect([both.status, both.body.error]).toEqual([409, "ambiguous"]);
    expect(both.body.candidates).toEqual([
      expect.objectContaining({ kind: "stock", symbol: "SUI" }),
      expect.objectContaining({ kind: "crypto", symbol: "SUI", name: "Sui", chain: "solana", token: "11111111111111111111111111111112" }),
    ]);
    const as = async (kind: string) => (await post<Placement>({ query: "SUI", kind, buyUsd: 5 })).body.options.map((o) => o.symbol);
    expect(await as("stock")).toEqual(["SUIx"]);
    expect(await as("crypto")).toEqual(["SUI"]);
  });

  it("the coin is still a candidate while its rank is lost, and a kind never falls back to another one", async () => {
    seed("ethereum", addr(61), "NEARon", { provider: "ondo", ticker: "NEAR" });
    seed("bsc", addr(62), "NEAR"); // on a curated list; CoinGecko's rank is gone
    expect((await post<{ error: string }>({ query: "NEAR", buyUsd: 5 })).body.error).toBe("ambiguous");
    seed("ethereum", addr(63), "WMTx", { provider: "xstocks", ticker: "WMT" });
    seed("ethereum", addr(64), "PEAR");
    expect((await post<{ error: string }>({ query: "WMT", kind: "crypto", buyUsd: 5 })).status).toBe(404);
    expect((await post<{ error: string }>({ query: "PEAR", kind: "stock", buyUsd: 5 })).status).toBe(404);
    expect((await post<Placement>({ query: "WMT", buyUsd: 5 })).body.kind).toBe("stock");
  });

  it("gold and a company whose ticker is GOLD: both are named, the kind picks one", async () => {
    seed("ethereum", "0x68749665ff8d2d112fa859aa293f07a622782f38", "XAUt");
    seed("ethereum", addr(65), "GOLDx", { provider: "xstocks", ticker: "GOLD" });
    expect((await post<{ error: string }>({ query: "gold", buyUsd: 5 })).body.error).toBe("ambiguous");
    expect((await post<Placement>({ query: "gold", kind: "commodity", buyUsd: 5 })).body.kind).toBe("commodity");
    expect((await post<Placement>({ query: "gold", kind: "stock", buyUsd: 5 })).body.options.map((o) => o.symbol)).toEqual(["GOLDx"]);
  });

  it("refuses what isn't in the catalog, and a request that names nothing", async () => {
    expect((await post<{ error: string }>({ query: "ZZZZ", buyUsd: 10 })).status).toBe(404);
    expect((await post<{ error: string }>({ buyUsd: 10 })).status).toBe(400);
  });
});

describe("a full basket in the editor", () => {
  it("60 rows asked twice are answered, and a third round in the same minute is refused: the panel asks only for rows in sight", async () => {
    const tokens = Array.from({ length: 60 }, (_, i) => addr(0x500 + i));
    tokens.forEach((t, i) => seed("ethereum", t, `W${i}`));
    const round = async (buyUsd: number) => Promise.all(tokens.map((token) => post<Placement>({ chain: "ethereum", token, buyUsd }).then((r) => r.status)));
    const started = Date.now();
    expect(new Set(await round(16.6))).toEqual(new Set([200]));
    expect(new Set(await round(41.5))).toEqual(new Set([200]));
    // 120 placements, read from the store: nothing a round of them could overload.
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(new Set(await round(83))).toEqual(new Set([429]));
  });
});

describe("moving the money to an option's chain, with two chains on", () => {
  beforeEach(async () => {
    await server.close();
    app.stop();
    app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock,ethereum,solana", DIVERSIFY_AUTH: "none" }));
    server = await buildServer(app);
  });

  it("is priced by the route this engine runs (Relay), and is not called a preview", async () => {
    seed("ethereum", addr(40), "NVDAon", { provider: "ondo", ticker: "NVDA" });
    const deposit = { chain: "solana", coin: "USDC" } as const;
    const res = await post<Placement>({ query: "NVDA", buyUsd: 10_000, deposit });
    expect(res.status).toBe(200);
    expect(res.body.notes.join(" ")).not.toMatch(/not run by this engine/);
    const runnable = laneRoutes(() => true, LANE_RUNNABLE).filter((r) => r.executable);
    const funding = res.body.options.find((o) => o.chain === "ethereum")?.costPct.funding;
    expect(funding).toBe(fundingPctOf(runnable, deposit, "ethereum", 10_000, app.store.getSettings().crossChain.maxBridgeFeePct));
  });

  it("a cheaper route that is plan-only brings no money: a buy's funding cost leaves it out", () => {
    const route = (provider: "relay" | "cctp", fixedUsd: number, executable: boolean): LaneRoute => ({
      from: { chain: "solana", coin: "USDC" },
      to: { chain: "ethereum", coin: "USDC" },
      provider,
      fixedUsd,
      bps: 0,
      timeSec: 1,
      executable,
      reason: executable ? null : "plan-only",
      basis: "measured",
      asOf: "2026-12-24",
    });
    const deposit = { chain: "solana", coin: "USDC" } as const;
    const both = [route("relay", 0.05, true), route("cctp", 0.01, false)];
    expect(fundingPcts(both, ["ethereum"], deposit, 100, 0.5)).toEqual({ ethereum: 0.05 });
    expect(fundingPcts([route("cctp", 0.01, false)], ["ethereum"], deposit, 100, 0.5)).toEqual({ ethereum: null });
  });
});
