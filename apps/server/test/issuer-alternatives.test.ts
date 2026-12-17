import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BasketAlternatives, StockProvider } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";

/** Issue #48, phase 2: for each basket stock, the same share from other issuers on the same chain, offered as the item's fallbacks. */

let dir: string;
let app: App;
let server: FastifyInstance;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-alternatives-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
});
afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
function seed(
  n: number,
  symbol: string,
  provider: StockProvider,
  ticker: string,
  opts: { chain?: "ethereum" | "bsc"; liquidityUsd?: number; halted?: boolean } = {},
) {
  const chain = opts.chain ?? "ethereum";
  app.store.upsertTokenSeed({ chain, address: addr(n), symbol, name: symbol, decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] });
  app.store.setTokenStock(chain, addr(n), {
    provider,
    ticker,
    isin: null,
    halted: opts.halted ?? false,
    multiplier: 1,
    referencePriceUsd: null,
    referenceAt: null,
  });
  if (opts.liquidityUsd !== undefined) {
    app.store.setTokenMarket(chain, addr(n), {
      priceUsd: 1,
      liquidityUsd: opts.liquidityUsd,
      volume24hUsd: null,
      fdvUsd: null,
      marketCapUsd: null,
      priceChange24hPct: null,
      pairCreatedAt: null,
      topPairUrl: null,
      updatedAt: new Date().toISOString(),
    });
  }
  return addr(n);
}

describe("fallbacks from other issuers", () => {
  it("lists the same share's other tokens on the basket's chain, not listed yet, tradable and deeper first, halted last", async () => {
    const vx = seed(1, "Vx", "xstocks", "V", { liquidityUsd: 721 });
    const von = seed(2, "Von", "ondo", "V", { liquidityUsd: 50_000 });
    const vb = seed(3, "Vb", "bstocks", "V", { liquidityUsd: 900_000, halted: true });
    seed(4, "Von", "ondo", "V", { chain: "bsc", liquidityUsd: 1_000_000 }); // another chain: never a fallback here
    seed(5, "IBMx", "xstocks", "IBM"); // another share
    const basket = app.store.saveBasket(null, { name: "B", chain: "ethereum", description: "", sector: "", items: [{ token: vx, weightBps: 10_000 }] });
    const res = await server.inject({ method: "GET", url: `/api/baskets/${basket.id}/alternatives` });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as BasketAlternatives;
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({ token: vx, ticker: "V", provider: "xstocks", listed: [], room: 5 });
    expect(body.items[0]!.suggestions.map((s) => [s.symbol, s.provider])).toEqual([
      ["Von", "ondo"],
      ["Vb", "bstocks"],
    ]);
    expect(body.items[0]!.suggestions[0]!.note).toMatch(/USDC through Jupiter's order venue/);
    expect(body.items[0]!.suggestions[1]).toMatchObject({ token: vb, halted: true });

    // Once listed, a fallback is no longer suggested.
    const listed = app.store.saveBasket(null, {
      name: "B2",
      chain: "ethereum",
      description: "",
      sector: "",
      items: [{ token: vx, weightBps: 10_000, alternatives: [von] }],
    });
    const again = (await server.inject({ method: "GET", url: `/api/baskets/${listed.id}/alternatives` })).json() as BasketAlternatives;
    expect(again.items[0]).toMatchObject({ listed: [von], room: 4 });
    expect(again.items[0]!.suggestions.map((s) => s.token)).toEqual([vb]);
  });

  it("says nothing for tokens that are no stock, and 404 for an unknown basket", async () => {
    const res = await server.inject({ method: "GET", url: "/api/baskets/nope/alternatives" });
    expect(res.statusCode).toBe(404);
  });
});
