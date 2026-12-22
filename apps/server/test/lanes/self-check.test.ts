import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ChainKey, COMMODITY_TOKENS, type StockInfo } from "@diversify/shared";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type App, createApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { selfCheck } from "../../src/engine/self-check.ts";

let dir: string;
let app: App;
let clock = new Date("2026-12-22T10:00:00Z");
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-self-check-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
});
afterEach(() => {
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
function token(address: string, symbol: string, stock?: Partial<StockInfo>) {
  app.store.upsertTokenSeed({ chain: "ethereum", address, symbol, name: symbol, decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] });
  const blank = { provider: "ondo" as const, ticker: symbol, isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null };
  if (stock) app.store.setTokenStock("ethereum", address, { ...blank, ...stock });
  return address;
}

it("known assets of every kind: one warning when one stops answering, one line when all answer again", async () => {
  const paxg = COMMODITY_TOKENS.find((c) => c.symbol === "PAXG")!.address;
  const link = token(addr(1), "LINK");
  const all = [link, token(addr(2), "NVDAon", { ticker: "NVDA" }), token(addr(3), "SPYon", { ticker: "SPY" }), token(paxg, "PAXG")];
  app.store.setTokenRanks([{ chain: "ethereum", address: link, rank: 12, coingeckoId: "chainlink" }]);
  const asked: string[] = [];
  const run = async () => {
    const deps = {
      store: app.store,
      chains: { enabled: (c: ChainKey) => c === "ethereum", get: () => ({ estimateSwapFee: async () => 1n }) },
      prices: app.prices,
      bus: app.bus,
      liquidity: {
        enqueue: (t: { address: string }) => (asked.push(t.address), "queued" as const),
        enqueueSpare: () => "skipped" as const,
        position: () => null,
        waitOf: () => null,
      },
      now: () => clock,
    };
    await selfCheck(deps as unknown as Parameters<typeof selfCheck>[0]);
    return (app.store.db.prepare("SELECT message FROM events WHERE type = 'selfcheck' ORDER BY id").all() as { message: string }[]).map((e) => e.message);
  };
  const quote = (tokens: string[]) => {
    for (const t of tokens) app.store.setKv(`tradability:ethereum:${t.toLowerCase()}`, { checkedAt: clock.toISOString(), sizes: [] });
  };
  const later = (hours: number) => (clock = new Date(clock.getTime() + hours * 3_600_000));

  // The first day: nothing is quoted yet, and that is no fault.
  expect(await run()).toEqual([]);
  expect(asked).toHaveLength(4);
  quote(all);
  later(25);
  quote(all);
  expect(await run()).toEqual([]);

  later(49);
  quote(all.slice(1));
  const failed = ["The daily check of known assets failed: LINK had no quote for two days"];
  expect(await run()).toEqual(failed);
  later(1);
  expect(await run()).toEqual(failed);
  quote(all);
  expect(await run()).toEqual([...failed, "The daily check of known assets passes again"]);

  // The owner switched the lists off: stocks come from nowhere else, so nothing is wrong with them.
  const { marketData } = app.store.getSettings();
  app.store.updateSettings({ marketData: { ...marketData, tokenLists: false } });
  later(49);
  quote([link, paxg]);
  expect(await run()).toHaveLength(2);
});
