import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AssetKind, catalogAssets, type ChainKey, COMMODITY_TOKENS, isLookalike, lookalikeKeys, TokenQuery, trustTier, TrustTier } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type App, createApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { previewPlacement } from "../../src/engine/placement.ts";

let dir: string;
let app: App;
const KNOWN = lookalikeKeys().map((k) => {
  const at = k.indexOf(":");
  return { chain: k.slice(0, at) as ChainKey, address: k.slice(at + 1) };
});

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-lookalikes-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  // As kind to them as a list can be: a curated list, a rank, and CoinGecko's id of the real metal.
  const seed = (t: { chain: ChainKey; address: string }, symbol: string) =>
    app.store.upsertTokenSeed({ ...t, symbol, name: "Tether Gold", decimals: 6, logoUrl: null, source: "test", verified: true, tags: [] });
  for (const t of KNOWN) seed(t, "XAUT");
  for (const c of COMMODITY_TOKENS) seed({ chain: c.chain, address: c.address }, c.symbol);
  app.store.setTokenRanks([...KNOWN, ...COMMODITY_TOKENS].map(({ chain, address }) => ({ chain, address, rank: 40, coingeckoId: "tether-gold" })));
});
afterEach(() => {
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

const place = (req: { query?: string; chain?: ChainKey; token?: string }) =>
  previewPlacement({ store: app.store, chains: app.chains, prices: app.prices }, { buyUsd: 10, ...req });

describe("known look-alikes", () => {
  it("none is a pinned token", () => {
    expect(KNOWN.length).toBe(72);
    expect(COMMODITY_TOKENS.filter((c) => isLookalike(c.chain, c.address))).toEqual([]);
  });

  it("nothing offers one: not gold's placement, not its own, not the catalog, not a search", async () => {
    const refused = (o: { chain: ChainKey; address: string }) => isLookalike(o.chain, o.address);
    for (const query of ["gold", "XAUT", "PAXG"]) {
      const { options } = await place({ query });
      expect(options.length).toBeGreaterThan(COMMODITY_TOKENS.length);
      for (const o of options.filter(refused)) expect([o.recommended, o.why?.code]).toEqual([false, "unverified"]);
      for (const o of options.filter((x) => !refused(x))) expect(o.checks.find((c) => c.code === "verified")?.ok).toBe(true);
    }
    for (const t of KNOWN) {
      const own = (await place({ chain: t.chain, token: t.address })).options.find((o) => o.address === t.address)!;
      expect(own.checks.find((c) => c.code === "verified")?.ok).toBe(false);
    }
    const tokens = app.store.queryTokens(TokenQuery.parse({ limit: 200 })).items;
    expect(tokens.filter(refused).length).toBeGreaterThan(0);
    expect(tokens.filter(refused).every((t) => trustTier(t) === TrustTier.unverified)).toBe(true);
    for (const kind of AssetKind.options)
      expect(
        catalogAssets(kind, tokens)
          .flatMap((a) => a.tokens)
          .filter(refused),
      ).toEqual([]);
    expect(app.store.queryTokens(TokenQuery.parse({ q: "XAUT", limit: 200 })).items.filter(refused)).toEqual([]);
  });
});
