import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Placement, StockProvider } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import { type App, createApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";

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
function seed(chain: "ethereum" | "bsc", address: string, symbol: string, stock?: { provider: StockProvider; ticker: string }) {
  app.store.upsertTokenSeed({ chain, address, symbol, name: symbol, decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] });
  if (stock) app.store.setTokenStock(chain, address, { ...stock, isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null });
}
async function post<T>(body: unknown, headers: Record<string, string> = {}) {
  const res = await server.inject({ method: "POST", url: "/api/assets/placement", payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}

describe("POST /api/assets/placement", () => {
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
    expect(app.store.sameAssetElsewhere({ chain: "ethereum", address: XAUT, stock: null })).toEqual([{ chain: "bsc", address: XAUT0_BSC }]);

    const gold = await post<Placement>({ query: "gold", buyUsd: 10 });
    expect(gold.body.options.map((o) => `${o.symbol}@${o.chain}`).sort()).toEqual(["XAUt0@bsc", "XAUt@ethereum"]);
    const check = (symbol: string, code: string) => gold.body.options.find((o) => o.symbol === symbol)!.checks.find((c) => c.code === code)!;
    expect(check("XAUt", "native").ok).toBe(true);
    expect(check("XAUt0", "native").ok).toBe(false);
    expect(check("XAUt0", "verified").ok).toBe(true);
    expect(gold.body.options.find((o) => o.symbol === "XAUt0")!.issuer).toBe("tether");
  });

  it("refuses what isn't in the catalog, and a request that names nothing", async () => {
    expect((await post<{ error: string }>({ query: "ZZZZ", buyUsd: 10 })).status).toBe(404);
    expect((await post<{ error: string }>({ buyUsd: 10 })).status).toBe(400);
  });
});
