import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BasketItem, type ChainKey, otherShare, sameShare, type StockInfo } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import { type App, createApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { type BuyTerms, buyTerms, networkFees, previewPlacement } from "../../src/engine/placement.ts";
import { buyableAs, wrongTokens } from "../../src/engine/representations.ts";

// What may stand in a basket: no known look-alike, and as a stock's alternative only another token of the same share (ADR 0012).

let dir: string;
let app: App;
let server: FastifyInstance;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-identity-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock,solana,bsc,ethereum", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
});
afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

const FAKE_XAUT = "BqqwjLdgXzNErmpayZ3AahXNfAq9jGdcPLtjFLeNzVAK";
const XAUT0 = "AymATz4TCL9sWNEEV9Kvyz45CHVhDZ6kUgjTJPzLpU9P";
const FAKE_GLDX = "H6vrwAfKpY8haMFBGxTomExm5JouksyAFHtd5FCfpump";
const GLDX = "Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re";
let next = 1;
const addr = () => `0x${(next++).toString(16).padStart(40, "0")}`;

function token(chain: ChainKey, address: string, symbol: string, stock?: Partial<StockInfo>) {
  app.store.upsertTokenSeed({ chain, address, symbol, name: symbol, decimals: 8, logoUrl: null, source: "test", verified: true, tags: [] });
  const blank = { provider: "ondo" as const, ticker: symbol, isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null };
  if (stock) app.store.setTokenStock(chain, address, { ...blank, ...stock });
  return address;
}
const US = { country: "US", mic: "XNAS" };
const x = (ticker: string, underlyingIsin: string, listing: StockInfo["listing"] = US) => ({ provider: "xstocks" as const, ticker, underlyingIsin, listing });

async function save(chain: ChainKey, items: BasketItem[], id?: string) {
  const res = await server.inject({ method: id ? "PUT" : "POST", url: `/api/baskets${id ? `/${id}` : ""}`, payload: { name: "b", chain, items } });
  return { status: res.statusCode, body: res.json() };
}
const item = (t: string, ...alternatives: string[]): BasketItem => ({ token: t, weightBps: 10_000, ...(alternatives.length ? { alternatives } : {}) });
const stored = (chain: ChainKey, items: BasketItem[]) => app.store.saveBasket(null, { name: "old", chain, description: "", sector: "", items });

describe("known look-alikes", () => {
  it("can't be saved in a basket: not as an item, not as an alternative, and not again when one is already there", async () => {
    token("solana", FAKE_XAUT, "XAUT");
    token("solana", XAUT0, "XAUt0");
    for (const items of [[item(FAKE_XAUT)], [item(XAUT0, FAKE_XAUT)]]) {
      const added = await save("solana", items);
      expect([added.status, added.body.error]).toEqual([400, "lookalike"]);
      const old = stored("solana", items);
      const again = await save("solana", old.items, old.id);
      expect(again.status).toBe(400);
      expect(JSON.stringify(again.body)).toMatch(/copy.*[Rr]emove it/);
      // Nothing is taken out behind the owner's back, and taking it out by hand works.
      expect(app.store.getBasket(old.id)?.items).toEqual(old.items);
      expect((await save("solana", [item(XAUT0)], old.id)).status).toBe(200);
    }
  });

  it("a new strategy can't start on a basket that holds one, and a manual buy of one is refused", async () => {
    token("solana", FAKE_XAUT, "XAUT");
    const basket = stored("solana", [item(FAKE_XAUT)]);
    await server.inject({ method: "POST", url: "/api/vault/init", payload: { password: "correct horse battery staple" } });
    const walletId = (await server.inject({ method: "POST", url: "/api/wallets", payload: { mode: "generate", chain: "solana", label: "w" } })).json().id;
    const s = await server.inject({
      method: "POST",
      url: "/api/strategies",
      payload: { name: "s", walletId, percentBps: 10_000, triggerAssets: ["*"], allocation: { mode: "basket", basketId: basket.id } },
    });
    expect([s.statusCode, s.body]).toEqual([400, expect.stringContaining("lookalike")]);
    const buy = await server.inject({
      method: "POST",
      url: "/api/trade/execute",
      payload: { walletId, assetIn: "native", assetOut: FAKE_XAUT, amountIn: "1", confirm: true },
    });
    expect([buy.statusCode, buy.body]).toEqual([400, expect.stringContaining("lookalike")]);
  });

  it("one that got a stock row from a list is never verified, suggested or shown", async () => {
    token("solana", GLDX, "GLDx", x("GLD", "US78463V1070"));
    token("solana", FAKE_GLDX, "GLDx", x("GLD", "US78463V1070"));
    const { options } = await previewPlacement({ store: app.store, chains: app.chains, prices: app.prices }, { chain: "solana", token: GLDX, buyUsd: 5 });
    const ok = (a: string) => options.find((o) => o.address === a)?.checks.find((c) => c.code === "verified")?.ok;
    expect([ok(GLDX), ok(FAKE_GLDX)]).toEqual([true, false]);
    const basket = stored("solana", [item(GLDX)]);
    const res = await server.inject({ method: "GET", url: `/api/baskets/${basket.id}/alternatives` });
    expect(res.json().items[0].suggestions).toEqual([]);
    const page = await server.inject({ method: "GET", url: "/api/assets/catalog?kind=etf" });
    expect(page.json().rows.map((r: { options: number }) => r.options)).toEqual([1]);
  });
});

describe("a stock's alternatives", () => {
  it("a new one must be the same share; one saved before stays saved", async () => {
    const apple = token("ethereum", addr(), "AAPLx", x("AAPL", "US0378331005"));
    const nvidia = token("ethereum", addr(), "NVDAon", { ticker: "NVDA" });
    const coin = token("ethereum", addr(), "AAPL");
    for (const alt of [nvidia, coin]) {
      const added = await save("ethereum", [item(apple, alt)]);
      expect([added.status, JSON.stringify(added.body)]).toEqual([400, expect.stringContaining("other_share")]);
    }
    const old = stored("ethereum", [item(apple, nvidia)]);
    expect((await save("ethereum", old.items, old.id)).status).toBe(200);
    // Known to the basket, but as something else: a new pair is judged as new.
    const two = stored("ethereum", [
      { token: apple, weightBps: 5_000 },
      { token: nvidia, weightBps: 5_000 },
    ]);
    expect((await save("ethereum", [item(apple, nvidia)], two.id)).status).toBe(400);
  });

  it("the engine never buys another company's token for it, says so, and leaves alone what it can't tell", () => {
    const air = token("ethereum", addr(), "AI.FRx", x("AI.FR", "FR0000120073", { country: "FR", mic: "XPAR" }));
    const arteris = token("ethereum", addr(), "AIPon", { ticker: "AIP" });
    const airToo = token("ethereum", addr(), "bAI", { provider: "xstocks", ticker: "AIR", underlyingIsin: "FR0000120073" });
    const plain = token("ethereum", addr(), "AIR");
    const it = item(air, arteris, airToo, plain);
    expect(buyableAs(app.store, "ethereum", it)).toEqual([air, airToo, plain]);
    expect(wrongTokens(app.store, "ethereum", it)).toEqual([expect.stringMatching(/AIPon.*not the share of AI\.FRx/)]);
    expect(buyableAs(app.store, "ethereum", item(air))).toEqual([air]);
  });

  it("a different ISIN is another share whatever the ticker; a ticker written differently or a company's second class is not told apart", () => {
    const t = (symbol: string, stock: Partial<StockInfo>) => ({ symbol, stock: { provider: "ondo" as const, ticker: symbol, ...stock } });
    expect(otherShare(t("NVDAx", x("NVDA", "US67066G1040")), t("NVDAx", x("NVDA", "US0000000001")))).toBe(true);
    expect(otherShare(t("BRK.Bx", x("BRK.B", "US0846707026")), t("BRKBB", { provider: "bstocks", ticker: "BRKB" }))).toBe(false);
    expect(otherShare(t("GOOGLx", x("GOOGL", "US02079K3059")), t("GOOGon", { ticker: "GOOG" }))).toBe(false);
    expect(otherShare(t("AAPLx", x("AAPL", "US0378331005")), { symbol: "AAPL", stock: null })).toBe(false);
  });

  // The pairs in the owner's baskets, as the issuers' lists described them on 2026-12-22.
  it.each([
    ["ethereum", ["AAPLx", x("AAPL", "US0378331005")], [["AAPLon", "ondo", "AAPL"]]],
    [
      "bsc",
      ["SPCXB", { provider: "bstocks", ticker: "SPCX" }],
      [
        ["SPCXx", "xstocks", "SPCX", "US84615Q1031"],
        ["SPCXon", "ondo", "SPCX"],
      ],
    ],
    ["ethereum", ["ANTx", x("ANT", "US03703U1079")], [["ANTon", "ondo", "ANT"]]],
    [
      "ethereum",
      ["TSLAx", x("TSLA", "US88160R1014")],
      [
        ["bTSLA", "xstocks", "TSLA", "US88160R1014"],
        ["TSLAon", "ondo", "TSLA"],
      ],
    ],
    [
      "bsc",
      ["GOOGLB", { provider: "bstocks", ticker: "GOOGL" }],
      [
        ["GOOGLx", "xstocks", "GOOGL", "US02079K3059"],
        ["GOOGLon", "ondo", "GOOGL"],
      ],
    ],
    ["ethereum", ["NVDAx", x("NVDA", "US67066G1040")], [["NVDAon", "ondo", "NVDA"]]],
    ["ethereum", ["SPYx", x("SPY", "US78462F1030")], [["SPYon", "ondo", "SPY"]]],
    [
      "bsc",
      ["BRKBB", { provider: "bstocks", ticker: "BRK.B" }],
      [
        ["BRK.Bx", "xstocks", "BRK.B", "US0846707026"],
        ["BRK.Bon", "ondo", "BRK.B"],
      ],
    ],
  ] as [ChainKey, [string, Partial<StockInfo>], [string, StockInfo["provider"], string, string?][]][])(
    "on %s %j keeps its own",
    async (chain, [symbol, stock], alts) => {
      const main = token(chain, addr(), symbol, stock);
      const others = alts.map(([s, provider, ticker, underlyingIsin]) =>
        token(chain, addr(), s, { provider, ticker, ...(underlyingIsin ? { underlyingIsin, listing: US } : {}) }),
      );
      const row = (a: string) => app.store.getToken(chain, a)!;
      expect(others.every((a) => sameShare(row(main), row(a)))).toBe(true);
      const saved = await save(chain, [item(main, ...others)]);
      expect([saved.status, JSON.stringify(saved.body)]).toEqual([200, expect.any(String)]);
      expect(buyableAs(app.store, chain, item(main, ...others))).toEqual([main, ...others]);
    },
  );
});

describe("a token whose address no trusted source confirms", () => {
  it("is saved, named in the answer every time, and written down once, when it is added", async () => {
    const odd = token("bsc", addr(), "ODD");
    const share = token("bsc", addr(), "NVDAon", { ticker: "NVDA" });
    const items = [
      { token: share, weightBps: 5_000 },
      { token: odd, weightBps: 5_000 },
    ];
    const warnings = () => app.store.db.prepare("SELECT message FROM events WHERE type = 'baskets' AND level = 'warn'").all();
    const made = await save("bsc", items);
    expect(made).toMatchObject({ status: 200, body: { unverified: [{ chain: "bsc", token: odd, symbol: "ODD" }] } });
    const again = await save("bsc", items, made.body.id);
    expect(again.body.unverified).toHaveLength(1);
    expect(warnings()).toHaveLength(1);
    expect((await save("bsc", [item(share)])).body.unverified).toBeUndefined();
  });
});

describe("placement counts a buy's network fee as the executor does", () => {
  it("a strategy's vault and its send to a recipient are in the fee; without a strategy they aren't", async () => {
    const driver = { estimateSwapFee: async () => 100n, estimateApprovalFee: async () => 20n, estimateDeliveryFee: async () => 30n };
    const deps = { chains: { enabled: () => true, get: () => driver }, prices: { valueUsd: async (_c: ChainKey, _a: string, n: bigint) => Number(n) } };
    const fee = async (terms: Partial<BuyTerms>) =>
      (await networkFees(deps as unknown as Parameters<typeof networkFees>[0], ["bsc"], { ...buyTerms(app.store, undefined), ...terms })).bsc;
    expect(await fee({})).toBe(120);
    expect(await fee({ transfers: 1 })).toBe(150);
    expect(await fee({ transfers: 1, vaultOn: "bsc" })).toBe(315);
    expect(await fee({ vaultOn: "ethereum" })).toBe(120);
  });
});
