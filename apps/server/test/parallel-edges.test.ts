import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED, SolanaError } from "@solana/kit";
import { NATIVE, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS, registerMockToken } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { classifyFailure } from "../src/engine/failure.ts";

/** Wallets shared by several steps (ADR 0015): what the owner or a node that is behind may do while they run. */

const mUSD = MOCK_TOKENS[0]!.address;
const E6 = 10n ** 6n;
const E18 = 10n ** 18n;

let dir: string;
let app: App;
let server: FastifyInstance;
const start = async (env: Record<string, string> = {}) => {
  app = await createApp(
    loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none", DIVERSIFY_PARALLEL_LEGS: "true", DIVERSIFY_SWEEP: "true", ...env }),
  );
  server = await buildServer(app);
  await post("/api/vault/init", { password: "correct horse battery staple" });
  app.chains.mock.maxParallelBuys = 4;
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "diversify-edges-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function post<T>(url: string, payload: object): Promise<T> {
  const res = await server.inject({ method: "POST", url, payload });
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
}

/** Four planned buys of one batch on a funded wallet. */
async function batch(): Promise<Wallet> {
  const chain = app.chains.mock;
  const wallet = await post<Wallet>("/api/wallets", { mode: "generate", chain: "mock", label: "W" });
  const tokens = Array.from({ length: 4 }, (_, i) => `0x${(i + 0xe000).toString(16).padStart(40, "0")}`);
  tokens.forEach((address, i) => registerMockToken({ address, symbol: `E${i}`, name: `Edge ${i}`, decimals: 18, priceUsd: 10 }));
  const basket = await post<{ id: string }>("/api/baskets", { name: "B", chain: "mock", items: tokens.map((token) => ({ token, weightBps: 2_500 })) });
  await post("/api/strategies", {
    name: "S",
    enabled: true,
    walletId: wallet.id,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.id },
    maxAssetsPerBuy: "all",
    destination: { mode: "hold" },
  });
  chain.injectDeposit(wallet.address, NATIVE, E18);
  await app.monitor.tick("mock");
  chain.injectDeposit(wallet.address, mUSD, 40n * E6);
  await app.monitor.tick("mock");
  await app.scheduler.tick();
  return wallet;
}
const buys = () => app.store.listExecutions({ limit: 50, offset: 0 }).items.filter((e) => e.kind === "auto_buy");

describe("a wallet shared by several steps", () => {
  it("both settings are off in production until they are set, each by its own variable", async () => {
    await start();
    vi.stubEnv("VITEST", "");
    vi.resetModules();
    const { loadConfig: production } = await import("../src/config.ts");
    vi.unstubAllEnvs();
    const read = (env: Record<string, string>) => {
      const { parallelLegs, sweep } = production({ DIVERSIFY_DATA_DIR: dir, ...env });
      return { parallelLegs, sweep };
    };
    expect(read({})).toEqual({ parallelLegs: false, sweep: false });
    expect(read({ DIVERSIFY_PARALLEL_LEGS: "true" })).toEqual({ parallelLegs: true, sweep: false });
    expect(read({ DIVERSIFY_SWEEP: "true" })).toEqual({ parallelLegs: false, sweep: true });
  });

  it("disabled while its buys are being prepared: none of them is signed", async () => {
    await start();
    const wallet = await batch();
    const chain = app.chains.mock;
    const simulate = chain.simulate.bind(chain);
    vi.spyOn(chain, "simulate").mockImplementation(async (...a) => {
      app.store.updateWallet(wallet.id, { enabled: false });
      return simulate(...a);
    });
    const broadcast = vi.spyOn(chain, "broadcast");
    await app.executor.tick();
    await app.executor.drain(2_000);
    expect(buys()).toHaveLength(4);
    expect(buys().flatMap((e) => app.store.getExecution(e.id)!.txs)).toEqual([]);
    expect(broadcast).not.toHaveBeenCalled();
  });

  it.each([
    ["both off: read as before", { DIVERSIFY_PARALLEL_LEGS: "false", DIVERSIFY_SWEEP: "false" }, false],
    ["on: read at the block the last transaction landed in", {}, true],
  ])("the settings %s", async (_name, env, bound) => {
    await start(env);
    await batch();
    const chain = app.chains.mock;
    const status = chain.getTxStatus.bind(chain);
    vi.spyOn(chain, "getTxStatus").mockImplementation(async (...a) => {
      const s = await status(...a);
      return s.state === "confirmed" ? { ...s, height: 77n } : s;
    });
    const read = vi.spyOn(chain, "getBalance") as unknown as { mock: { calls: [string, string, { atHeight?: bigint }?][] } };
    const [first, ...rest] = buys();
    await app.executor.drive(first!.id);
    read.mock.calls.length = 0;
    await app.executor.drive(rest[0]!.id);
    expect(app.store.getExecution(rest[0]!.id)?.status).toBe("confirmed");
    expect(read.mock.calls.some(([, , at]) => at?.atHeight === 77n)).toBe(bound);
  });

  it("a node that hasn't reached the block yet is waited for like any unreachable one, not counted as a failed buy", async () => {
    await start();
    const behind = new SolanaError(SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED, {
      contextSlot: 5n,
    });
    expect(classifyFailure(behind)).toEqual({ class: "infrastructure", code: "unreachable", retryable: true });
  });
});
