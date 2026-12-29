import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type SplitPreview, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_NATIVE_PRICE_USD, MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import type { ExecutionRow } from "../src/db/store.ts";

/** ADR 0034: next-split says what the next batch buys, fees, ledger and shared budget included. */

const BASKET = [2250, 1950, 1450, 1450, 1450, 770, 680].map((weightBps, i) => {
  const address = `0x00000000000000000000000000000000000001f${i + 1}`;
  MOCK_TOKENS.push({ address, symbol: `mT${i}`, name: `Mock T${i}`, decimals: 18, priceUsd: 10 + i });
  return { token: address, weightBps };
});
const mUSD = MOCK_TOKENS[0]!.address;
const usd = (n: number) => BigInt(Math.round(n * 1e6)); // mUSD has 6 decimals
const coin = (n: number) => BigInt(Math.round((n / MOCK_NATIVE_PRICE_USD) * 1e18));

let app: App;
let server: FastifyInstance;
let dir = "";
let w: Wallet;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-next-split-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  await call("POST", "/api/vault/init", { password: "correct horse battery staple" });
  w = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Main" });
  app.chains.mock.injectDeposit(w.address, NATIVE, 10n ** 18n);
  await app.monitor.tick("mock");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function call<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<T> {
  const res = await server.inject({ method, url, payload: body as object });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as T;
}

function fees(swapUsd: number, approvalUsd: number): void {
  vi.spyOn(app.chains.mock, "estimateSwapFee").mockResolvedValue(coin(swapUsd));
  vi.spyOn(app.chains.mock, "estimateApprovalFee").mockResolvedValue(coin(approvalUsd));
}

async function strategy(patch: Record<string, unknown>): Promise<Strategy> {
  const basket = await call<{ id: string }>("POST", "/api/baskets", { name: "Seven", chain: "mock", items: BASKET });
  return call<Strategy>("POST", "/api/strategies", {
    name: "Seven",
    enabled: true,
    walletId: w.id,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.id },
    schedule: { mode: "per_deposit" },
    catchUpBps: 0,
    maxFeePct: 2,
    ...patch,
  });
}

async function deposit(amount: number): Promise<ExecutionRow[]> {
  const rows = () => app.store.listExecutions({ limit: 1000, offset: 0 }).items;
  const before = new Set(rows().map((e) => e.id));
  app.chains.mock.injectDeposit(w.address, mUSD, usd(amount));
  await app.monitor.tick("mock");
  await app.scheduler.tick();
  return rows().flatMap((e) => (before.has(e.id) ? [] : [app.store.getExecution(e.id)!]));
}

const split = (s: Strategy) => call<SplitPreview>("POST", `/api/strategies/${s.id}/next-split`, {});
const shares = (p: SplitPreview) => new Map(p.rows.filter((r) => r.nextShareBps > 0).map((r) => [r.token, r.nextShareBps]));
const spentUsd = (e: ExecutionRow) => Number(e.amountIn) / 1e6;

describe("next-split says what the next batch buys", () => {
  it.each([
    {
      what: "a fee of 2.4 cents: a quarter of the limit asks for $4.80 a buy",
      fee: [0.02, 0.004],
      patch: { maxAssetsPerBuy: "auto" },
      amount: 12,
      buys: [2, 1],
    },
    {
      what: "a fee under a cent: the smallest buy is $0.30, and every token is over it",
      fee: [0.005, 0.001],
      patch: { maxAssetsPerBuy: "auto" },
      amount: 5,
      buys: [7, 7],
    },
    {
      what: "a number of tokens is held to the fee limit",
      fee: [0.02, 0.004],
      patch: { maxAssetsPerBuy: 20, executionMode: "instant" },
      amount: 4.4,
      buys: [3, 2],
    },
  ])("$what", async ({ fee, patch, amount, buys }) => {
    fees(fee[0]!, fee[1]!);
    const s = await strategy(patch);
    const counts: number[] = [];
    // The first batch gives the preview a size to go by, and what the tokens left out are owed: the next one is their turn.
    for (const e of await deposit(amount)) expect((await app.executor.drive(e.id)).status).toBe("confirmed");
    for (let n = 0; n < 2; n++) {
      const said = await split(s);
      expect(said.batchUsd).toBeCloseTo(amount, 2);
      const legs = await deposit(amount);
      expect(new Set(legs.map((e) => e.assetOut))).toEqual(new Set(shares(said).keys()));
      for (const e of legs) expect((spentUsd(e) / amount) * 10_000).toBeCloseTo(shares(said).get(e.assetOut!)!, -1);
      for (const e of legs) expect((await app.executor.drive(e.id)).status).toBe("confirmed");
      counts.push(legs.length);
    }
    expect(counts).toEqual(buys);
  });

  it('"all": a share too small to buy now is kept, and the preview does not call it bought', async () => {
    fees(0.02, 0.004); // the smallest buy is $1.20
    const s = await strategy({ maxAssetsPerBuy: "all" });
    await deposit(0.5);
    const said = await split(s);
    // The pot waits until its largest share is a buy: $1.20 / 22.5%.
    expect(said.batchUsd).toBeCloseTo(1.2 / 0.225, 3);
    expect([...shares(said)]).toEqual([[BASKET[0]!.token, 2250]]);
  });

  it("a pot too small for one buy is shown at the size it waits for", async () => {
    fees(0.02, 0.004);
    const s = await strategy({ maxAssetsPerBuy: "auto" });
    await deposit(0.5);
    const said = await split(s);
    expect(said.batchUsd).toBeCloseTo(1.2, 3);
    expect([...shares(said).values()]).toEqual([10_000]);
  });

  it("a fee that can't be read leaves the split by the weights", async () => {
    fees(0.02, 0.004);
    const s = await strategy({ maxAssetsPerBuy: "auto" });
    await deposit(0.5);
    vi.spyOn(app.chains.mock, "estimateSwapFee").mockRejectedValue(new Error("down"));
    expect(shares(await split(s)).size).toBe(7);
  });
});
