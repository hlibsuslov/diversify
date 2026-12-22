import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS, registerMockToken } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { BOOK_KEY } from "../src/engine/address-book.ts";

/** The engine's own waiting, on the simulator with its real loops: the chain and the venue answer at once, so what is left is hand-offs. */

const E18 = 10n ** 18n;
const COLD = "0x1111111111111111111111111111111111111111";
const [mUSD] = MOCK_TOKENS.map((t) => t.address);

let dir: string;
let app: App;
let server: FastifyInstance;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-kicks-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  vi.spyOn(app.catalog, "bootstrap").mockResolvedValue(undefined); // start() would download the token lists, past the end of the test
  server = await buildServer(app);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.drain(5_000);
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function post<T>(url: string, payload: object): Promise<T> {
  const res = await server.inject({ method: "POST", url, payload });
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
}

/** A strategy over `n` tokens that forwards what it buys, on a wallet with coin for fees. */
async function setup(n: number): Promise<{ wallet: Wallet; strategy: Strategy }> {
  await post("/api/vault/init", { password: "correct horse battery staple" });
  const wallet = await post<Wallet>("/api/wallets", { mode: "generate", chain: "mock", label: "W" });
  app.chains.mock.injectDeposit(wallet.address, NATIVE, E18);
  await app.monitor.tick("mock");
  app.store.setKv(BOOK_KEY, [{ id: "00000000-0000-4000-8000-000000000001", chain: "mock", address: COLD, label: "Cold", createdAt: new Date().toISOString() }]);
  const tokens = Array.from({ length: n }, (_, i) => `0x${(0xa00 + i).toString(16).padStart(40, "0")}`);
  tokens.forEach((address, i) => registerMockToken({ address, symbol: `T${i}`, name: `Token ${i}`, decimals: 18, priceUsd: 10 }));
  const basket = await post<{ id: string }>("/api/baskets", {
    name: "Eight",
    chain: "mock",
    items: tokens.map((token) => ({ token, weightBps: 10_000 / n })),
  });
  const strategy = await post<Strategy>("/api/strategies", {
    name: "Eight",
    enabled: true,
    walletId: wallet.id,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.id },
    maxAssetsPerBuy: "all",
    destination: { mode: "forward", address: COLD, delivery: "forward" },
  });
  return { wallet, strategy };
}

const rows = () => app.store.listExecutions({ limit: 500, offset: 0 }).items;

describe("the engine's hand-offs", () => {
  it("buys 8 tokens and forwards them within a few seconds of the deposit", async () => {
    const { wallet } = await setup(8);
    const funder = vi.spyOn(app.laneFunder, "wake");
    await app.start();
    const started = Date.now();
    app.chains.mock.injectDeposit(wallet.address, mUSD!, 800n * 10n ** 6n);
    const confirmed = () => rows().filter((e) => e.status === "confirmed").length;
    while (confirmed() < 16 && Date.now() - started < 45_000) await new Promise((r) => setTimeout(r, 20));
    const seconds = (Date.now() - started) / 1000;
    if (process.env.SPEED_OUT) appendFileSync(process.env.SPEED_OUT, `8 buys and 8 forwards: ${seconds.toFixed(1)} s\n`);
    expect(
      rows()
        .map((e) => [e.kind, e.status, e.error])
        .filter(([, s]) => s !== "confirmed"),
    ).toEqual([]);
    expect(rows().filter((e) => e.kind === "forward")).toHaveLength(8);
    expect(funder).toHaveBeenCalledTimes(1); // a deposit may owe a share to another chain
    // 28.9 s when every hand-off waited for a timer (2026-12-22). The simulator is scanned once a second; the rest is ours.
    expect(seconds).toBeLessThan(6);
  }, 60_000);

  it("does not spin while every buy keeps failing", async () => {
    const { wallet } = await setup(4);
    vi.spyOn(app.chains.mock, "quote").mockRejectedValue(new Error("fetch failed"));
    const looks = vi.spyOn(app.store, "dueExecutions");
    const rounds = vi.spyOn(app.store, "listStrategies");
    await app.start();
    app.chains.mock.injectDeposit(wallet.address, mUSD!, 400n * 10n ** 6n);
    await vi.waitFor(() => expect(rows()).toHaveLength(4), { timeout: 10_000, interval: 20 });
    looks.mockClear();
    rounds.mockClear();
    await new Promise((r) => setTimeout(r, 3_000));
    // The 1.5 s tick and one look after each of the four first tries.
    expect(looks.mock.calls.length).toBeLessThan(15);
    expect(rounds.mock.calls.length).toBeLessThan(25);
  }, 30_000);
});
