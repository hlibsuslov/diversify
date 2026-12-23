import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { NATIVE, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS, registerMockToken } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import type { ExecutionRow } from "../src/db/store.ts";
import { BOOK_KEY } from "../src/engine/address-book.ts";

const COLD = "0x1111111111111111111111111111111111111111";
const PASSWORD = "correct horse battery staple";
const mUSD = MOCK_TOKENS[0]!.address;
const E6 = 10n ** 6n;
const E18 = 10n ** 18n;

/**
 * The first send of a signed transaction asks again what the signature asked: the wallet is enabled and the recipient is allowed. The
 * simulator's transactions never expire unsent, like an EVM chain's: nothing but these checks ends one that may not go.
 */

let dir: string;
let app: App;
let server: FastifyInstance;
let sent: string[];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-22T10:00:00Z"));
  dir = mkdtempSync(join(tmpdir(), "diversify-first-send-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});
async function start(on: boolean) {
  app = await createApp(
    loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none", DIVERSIFY_PARALLEL_LEGS: String(on), DIVERSIFY_SWEEP: String(on) }),
  );
  server = await buildServer(app);
  await post("/api/vault/init", { password: PASSWORD });
  const chain = app.chains.mock;
  chain.maxParallelBuys = 4;
  chain.sweepMax = 6;
  sent = [];
  const broadcast = chain.broadcast.bind(chain);
  vi.spyOn(chain, "broadcast").mockImplementation(async (signed, ...rest) => {
    sent.push(signed.hash);
    return broadcast(signed, ...rest);
  });
}

async function post<T>(url: string, payload: object): Promise<T> {
  const res = await server.inject({ method: "POST", url, payload });
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
}

/** Four planned buys of one batch on a funded wallet. */
async function batch(delivery?: "forward" | "direct_or_defer"): Promise<Wallet> {
  const chain = app.chains.mock;
  const wallet = await post<Wallet>("/api/wallets", { mode: "generate", chain: "mock", label: "W" });
  const tokens = Array.from({ length: 4 }, (_, i) => `0x${(i + 0xd000).toString(16).padStart(40, "0")}`);
  tokens.forEach((address, i) => registerMockToken({ address, symbol: `F${i}`, name: `First ${i}`, decimals: 18, priceUsd: 10 }));
  if (delivery) app.store.setKv(BOOK_KEY, [{ id: "cold", createdAt: new Date().toISOString(), chain: "mock", address: COLD, label: "Cold" }]);
  const basket = await post<{ id: string }>("/api/baskets", { name: "B", chain: "mock", items: tokens.map((token) => ({ token, weightBps: 2_500 })) });
  await post("/api/strategies", {
    name: "S",
    enabled: true,
    walletId: wallet.id,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.id },
    maxAssetsPerBuy: "all",
    destination: delivery ? { mode: "forward", address: COLD, delivery } : { mode: "hold" },
  });
  chain.injectDeposit(wallet.address, NATIVE, E18);
  await app.monitor.tick("mock");
  chain.injectDeposit(wallet.address, mUSD, 40n * E6);
  await app.monitor.tick("mock");
  vi.setSystemTime(Date.now() + 60_000);
  await app.scheduler.tick();
  return wallet;
}
const row = (id: string) => app.store.getExecution(id)!;
const rows = (kind: ExecutionRow["kind"]) =>
  app.store
    .listExecutions({ limit: 50, offset: 0 })
    .items.filter((e) => e.kind === kind)
    .map((e) => row(e.id));
const go = async (steps: number, everyMs = 15_000) => {
  for (let i = 0; i < steps; i++) {
    vi.setSystemTime(Date.now() + everyMs);
    await app.executor.tick();
    await app.executor.drain(2_000);
  }
};
/** What the owner does while the key is in use, after the last look before the signature; returns what was signed then. */
function whileSigning(which: (label: string) => boolean, change: () => void) {
  const chain = app.chains.mock;
  const sign = chain.sign.bind(chain);
  const hashes: string[] = [];
  const spy = vi.spyOn(chain, "sign").mockImplementation(async (tx, ...rest) => {
    const signed = await sign(tx, ...rest);
    if (!which(tx.label)) return signed;
    hashes.push(signed.hash);
    change();
    return signed;
  });
  return { hashes, stop: () => spy.mockRestore() };
}
const outOfBook = () => app.store.setKv(BOOK_KEY, []);
const potUsd = () =>
  app.store.db.prepare("SELECT COALESCE(SUM(CAST(amount AS INTEGER)), 0) n FROM credits WHERE batch_id IS NULL AND asset = ?").get(mUSD) as { n: number };
const unsent = (hashes: string[]) => {
  expect(hashes.length).toBeGreaterThan(0);
  expect(sent.filter((h) => hashes.includes(h))).toEqual([]);
};

describe.each([
  ["both settings on", true],
  ["both settings off", false],
])("a signed transaction that was never sent, %s", (_name, on) => {
  it("buys parked by the emergency stop, their wallet disabled, the stop released: none goes out, the money is back in the pot", async () => {
    await start(on);
    const wallet = await batch();
    const parked = whileSigning(
      () => true,
      () => app.store.updateSettings({ killSwitch: true }),
    );
    await app.executor.tick();
    await app.executor.drain(2_000);
    parked.stop();
    expect(rows("auto_buy").filter((e) => e.status === "signed")).toHaveLength(on ? 4 : 1);
    app.store.updateWallet(wallet.id, { enabled: false });
    app.store.updateSettings({ killSwitch: false });
    await go(12);
    unsent(parked.hashes);
    expect(sent).toEqual([]);
    expect(rows("auto_buy").map((e) => [e.status, e.error])).toEqual(Array(4).fill(["skipped", "Wallet is disabled"]));
    expect(potUsd().n).toBe(Number(40n * E6));
    expect(app.executor.inFlight(wallet.id)).toBe(false);
  });

  it("the wallet is enabled again before the stop is released: each is signed anew once, and the dropped one never goes out", async () => {
    await start(on);
    const wallet = await batch();
    const parked = whileSigning(
      () => true,
      () => app.store.updateSettings({ killSwitch: true }),
    );
    await app.executor.tick();
    await app.executor.drain(2_000);
    parked.stop();
    app.store.updateWallet(wallet.id, { enabled: false });
    await go(2);
    expect(rows("auto_buy").map((e) => e.status)).toEqual(Array(4).fill("pending"));
    app.store.updateWallet(wallet.id, { enabled: true });
    app.store.updateSettings({ killSwitch: false });
    await go(30);
    unsent(parked.hashes);
    expect(rows("auto_buy").map((e) => e.status)).toEqual(Array(4).fill("confirmed"));
    for (const e of rows("auto_buy")) expect(e.txs.filter((t) => t.label === "swap" && t.state === "confirmed")).toHaveLength(1);
  });

  /** The next signature takes the nonce of the dropped one, as on an EVM chain; the simulator counts signatures instead. */
  const nonceFree = (wallet: Wallet, dropped: number) => {
    const { nonces } = app.chains.mock as unknown as { nonces: Map<string, number> };
    nonces.set(wallet.address, nonces.get(wallet.address)! - dropped);
  };

  it("signed anew byte for byte, with the nonce and the hash of the dropped one: only the new one is followed, and the buy ends with its swap", async () => {
    await start(on);
    const wallet = await batch();
    const parked = whileSigning(
      () => true,
      () => app.store.updateSettings({ killSwitch: true }),
    );
    await app.executor.tick();
    await app.executor.drain(2_000);
    parked.stop();
    app.store.updateWallet(wallet.id, { enabled: false });
    await go(2);
    nonceFree(wallet, parked.hashes.length);
    app.store.updateWallet(wallet.id, { enabled: true });
    app.store.updateSettings({ killSwitch: false });
    await go(30);
    const again = rows("auto_buy").filter((e) => e.txs[0]?.state === "expired");
    expect(again).toHaveLength(parked.hashes.length);
    expect(again.map((e) => e.txs[1]!.signed.hash).sort()).toEqual([...parked.hashes].sort());
    for (const e of again) {
      expect(e.txs.map((t) => [t.label, t.state])).toEqual([
        ["approve", "expired"],
        ["approve", "confirmed"],
        ["swap", "confirmed"],
      ]);
      expect(e.status).toBe("confirmed");
      expect(BigInt(e.actualOut!)).toBeGreaterThan(0n);
    }
  });

  it("forwards signed anew: the dropped transaction stays dropped, also when the new one is the same byte for byte", async () => {
    await start(on);
    const wallet = await batch("forward");
    const signing = whileSigning(
      (label) => label === "transfer",
      () => app.store.updateWallet(wallet.id, { enabled: false }),
    );
    // The buys first, so that the forwards are the same ones, together, both times.
    for (let i = 0; i < 40 && rows("forward").length < 4; i++) {
      vi.setSystemTime(Date.now() + 15_000);
      await app.executor.tick(new Set(rows("auto_buy").map((e) => e.id)));
      await app.executor.drain(2_000);
    }
    await app.executor.tick();
    await app.executor.drain(2_000);
    signing.stop();
    const dropped = rows("forward").filter((e) => e.txs.length > 0);
    expect(dropped.length).toBeGreaterThan(on ? 1 : 0);
    nonceFree(wallet, 1);
    app.store.updateWallet(wallet.id, { enabled: true });
    await go(20);
    for (const { id } of dropped) {
      const e = row(id);
      // What was dropped from a shared transaction goes alone, so only a single forward can be signed the same again.
      expect(e.txs[0]!.signed.hash).toBe(signing.hashes[0]);
      expect(e.txs[1]!.signed.hash === signing.hashes[0]).toBe(!on);
      expect(e.txs.map((t) => t.state)).toEqual(["expired", "confirmed"]);
      expect(e).toMatchObject({ status: "confirmed", actualOut: e.amountIn });
    }
  });

  it("forwards, their recipient taken out of the book: none goes out, and the tokens stay on the wallet", async () => {
    await start(on);
    const wallet = await batch("forward");
    const signing = whileSigning((label) => label === "transfer", outOfBook);
    await go(20, 1_000); // short steps: forwards wait only seconds for each other
    await go(20);
    unsent(signing.hashes);
    const forwards = rows("forward");
    expect(forwards).toHaveLength(4);
    if (on) expect(forwards.some((e) => (e.txs[0]?.sweep?.length ?? 0) > 1)).toBe(true);
    expect(forwards.map((e) => e.status)).toEqual(Array(4).fill("failed"));
    expect(forwards.every((e) => /not in the address book/.test(e.error ?? ""))).toBe(true);
    for (const e of forwards) expect(await app.chains.mock.getBalance(wallet.address, e.assetIn)).toBe(BigInt(e.amountIn));
  });

  it("forwards, their wallet disabled: none goes out", async () => {
    await start(on);
    const wallet = await batch("forward");
    const signing = whileSigning(
      (label) => label === "transfer",
      () => app.store.updateWallet(wallet.id, { enabled: false }),
    );
    await go(40);
    unsent(signing.hashes);
    expect(rows("forward").filter((e) => e.status === "confirmed" || e.status === "signed")).toEqual([]);
  });

  it("buys that pay their recipient directly, taken out of the book: none goes out, and the money is back in the pot", async () => {
    await start(on);
    await batch("direct_or_defer");
    const signing = whileSigning((label) => label === "swap", outOfBook);
    await go(20);
    unsent(signing.hashes);
    expect(rows("auto_buy").filter((e) => ["confirmed", "signed", "submitted", "pending"].includes(e.status))).toEqual([]);
    expect(potUsd().n).toBe(Number(40n * E6));
  });

  const withdrawal = async () => {
    const chain = app.chains.mock;
    const wallet = await post<Wallet>("/api/wallets", { mode: "generate", chain: "mock", label: "W" });
    chain.injectDeposit(wallet.address, NATIVE, E18);
    chain.injectDeposit(wallet.address, mUSD, 40n * E6);
    const order = (to: string) =>
      post<{ id: string }>("/api/withdraw", {
        walletId: wallet.id,
        asset: mUSD,
        amount: "1000",
        to,
        confirm: true,
        confirmNewAddress: { password: PASSWORD, saveAs: `Cold ${to.slice(-2)}` },
      });
    return { wallet, order };
  };

  it("a withdrawal whose recipient is taken out of the book ends unsent, and the next one goes", async () => {
    await start(on);
    const { order } = await withdrawal();
    const signing = whileSigning(() => true, outOfBook);
    const { id } = await order(COLD);
    await go(1);
    signing.stop();
    const next = await order("0x2222222222222222222222222222222222222222");
    await go(6);
    unsent(signing.hashes);
    expect(row(id)).toMatchObject({ status: "failed", error: expect.stringMatching(/not in the address book/) });
    expect(row(next.id).status).toBe("confirmed");
  });

  it("a withdrawal from a disabled wallet is refused as before, signed or not", async () => {
    await start(on);
    const { wallet, order } = await withdrawal();
    const signing = whileSigning(
      () => true,
      () => app.store.updateWallet(wallet.id, { enabled: false }),
    );
    const { id } = await order(COLD);
    await go(4);
    signing.stop();
    unsent(signing.hashes);
    expect(row(id)).toMatchObject({ status: "skipped", error: "Wallet is disabled" });
    const later = await order(COLD);
    await go(4);
    expect(row(later.id)).toMatchObject({ status: "skipped", error: "Wallet is disabled" });
    expect(signing.hashes).toHaveLength(1);
  });

  it("once a send was tried a node may hold it: it is sent again and followed, whatever was switched since", async () => {
    await start(on);
    const { wallet, order } = await withdrawal();
    vi.mocked(app.chains.mock.broadcast).mockRejectedValueOnce(new Error("timeout"));
    const { id } = await order(COLD);
    await app.executor.drain(2_000);
    expect(row(id)).toMatchObject({ status: "signed", txs: [{ state: "signed", sentAt: expect.any(Number) }] });
    const { hash } = row(id).txs[0]!.signed;
    app.store.updateWallet(wallet.id, { enabled: false });
    outOfBook();
    await go(4);
    expect(sent).toContain(hash);
    expect(row(id)).toMatchObject({ status: "confirmed", txs: [{ state: "confirmed", signed: { hash } }] });
  });
});
