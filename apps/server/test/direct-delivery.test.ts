import "./cheap-kdf.ts";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type Execution, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { avoidedVenues, avoidVenues } from "../src/engine/swap-retry.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_ACCOUNT_RENT, MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { DirectUnsupportedError } from "../src/chains/types.ts";
import { loadConfig } from "../src/config.ts";
import { publicExecution, type ExecutionRow } from "../src/db/store.ts";
import { BOOK_KEY } from "../src/engine/address-book.ts";
import { accountSetupTransactions, chooseDelivery } from "../src/engine/delivery.ts";
import { Executor } from "../src/engine/executor.ts";

/**
 * Direct delivery on the simulator chain: the swap itself pays the recipient (B), so no forward follows. The simulator signs,
 * broadcasts and confirms like a real chain, so these run the whole engine (scheduler, executor, monitor, API).
 */

const E18 = 10n ** 18n;
const [mUSD, mBTC, mETH] = MOCK_TOKENS.map((t) => t.address) as [string, string, string];
const PASSWORD = "correct horse battery staple";
const COLD = "0x1111111111111111111111111111111111111111";
const OTHER_COLD = "0x2222222222222222222222222222222222222222";
const FEE = 21_000n * 3_000_000_000n;

let dir: string;
let app: App;
let server: FastifyInstance;

async function boot() {
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  app.store.db.exec("PRAGMA synchronous = OFF"); // nothing here outlives the run
  server = await buildServer(app);
}

async function call<T>(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}

async function setupWallet(label = "Deposits"): Promise<Wallet> {
  if (!app.vault.initialized) expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
  const res = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label });
  expect(res.status).toBe(200);
  app.chains.mock.injectDeposit(res.body.address, NATIVE, 1n * E18); // gas money, before any strategy exists
  await app.monitor.tick("mock");
  return res.body;
}

async function toBook(address: string, label = "Cold wallet"): Promise<string> {
  const res = await call<{ id: string }>("POST", "/api/address-book", { chain: "mock", address, label, password: PASSWORD });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.id;
}

async function basket(items: { token: string; weightBps: number }[], name = "Basket"): Promise<string> {
  const res = await call<{ id: string }>("POST", "/api/baskets", { name, chain: "mock", items });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.id;
}

const direct = (address = COLD, delivery: "direct_or_defer" | "direct_or_forward" | "forward" = "direct_or_defer") => ({ mode: "forward", address, delivery });

/** A strategy that spends every deposit at once. Default basket: all mBTC. */
async function strategy(walletId: string, patch: Record<string, unknown> = {}): Promise<Strategy> {
  const { items, ...rest } = patch as { items?: { token: string; weightBps: number }[] };
  const res = await call<Strategy>("POST", "/api/strategies", {
    name: "Stack",
    enabled: true,
    walletId,
    percentBps: 10_000,
    triggerAssets: ["*", NATIVE],
    rebalance: "weights",
    maxAssetsPerBuy: 5,
    allocation: { mode: "basket", basketId: await basket(items ?? [{ token: mBTC, weightBps: 10_000 }]) },
    ...rest,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

async function deposit(walletId: string, asset: string, amount: bigint): Promise<Execution[]> {
  const before = new Set(app.store.listExecutions({ limit: 500, offset: 0 }).items.map((e) => e.id));
  const res = await call("POST", "/api/deposits/simulate", { walletId, asset, amount: amount.toString() });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  await app.scheduler.tick();
  return app.store
    .listExecutions({ limit: 500, offset: 0 })
    .items.filter((e) => !before.has(e.id))
    .reverse();
}

const balance = (who: string, asset: string) => app.chains.mock.getBalance(who, asset);
const forwards = () => app.store.listExecutions({ kind: "forward", limit: 100, offset: 0 });
const open = () => app.store.executionsByStatus(["pending", "quoted", "simulated", "signed", "submitted"]);
/** The swap transaction the simulator was given, decoded: where it pays and who signed it. */
const decoded = (e: ExecutionRow) => {
  const swap = [...e.txs].reverse().find((t) => t.label === "swap")!;
  return {
    ...(JSON.parse(Buffer.from(swap.signed.raw, "base64").toString()) as { to: string; signer: string; type: string; amountIn: string; minOut: string }),
    record: swap,
  };
};
const newExecutor = () =>
  new Executor({ store: app.store, chains: app.chains, vault: app.vault, bus: app.bus, prices: app.prices, catalog: app.catalog, config: app.config });
const addApiKey = (scope: "read" | "control" | "admin", secret: string) => {
  app.store.db
    .prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(`k-${secret}`, "agent", scope, createHash("sha256").update(secret).digest("hex"), new Date().toISOString());
  return { authorization: `Bearer ${secret}` };
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-direct-"));
  await boot();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("chooseDelivery", () => {
  const wallet = { address: "0x00000000000000000000000000000000000000aa" };
  const buy = (toAddress: string | null, delivery?: string, kind: "auto_buy" | "manual_buy" | "gas_topup" | "forward" = "auto_buy") => ({
    kind,
    toAddress,
    chain: "mock" as const,
    params: delivery ? { delivery } : {},
  });

  it("is direct only for a buy with another recipient under a direct policy", () => {
    expect(chooseDelivery(buy(COLD, "direct_or_defer"), wallet, false)).toEqual({ mode: "direct", policy: "direct_or_defer" });
    expect(chooseDelivery(buy(COLD, "direct_or_forward"), wallet, false).mode).toBe("direct");
    expect(chooseDelivery(buy(COLD, "direct_or_defer", "manual_buy"), wallet, false).mode).toBe("direct");
  });

  it("keeps the old behaviour for forward policy and for rows planned before policies existed", () => {
    expect(chooseDelivery(buy(COLD, "forward"), wallet, false).mode).toBe("forward");
    expect(chooseDelivery(buy(COLD), wallet, false)).toEqual({ mode: "forward", policy: "forward" });
    expect(chooseDelivery(buy(COLD, "nonsense"), wallet, false).mode).toBe("forward");
  });

  it("is none for hold, A = B (any case) and gas top-ups", () => {
    expect(chooseDelivery(buy(null, "direct_or_defer"), wallet, false).mode).toBe("none");
    expect(chooseDelivery(buy(wallet.address.toUpperCase().replace("0X", "0x"), "direct_or_defer"), wallet, false).mode).toBe("none");
    expect(chooseDelivery(buy(COLD, "direct_or_defer", "gas_topup"), wallet, false).mode).toBe("none");
  });

  it("stays forward for a contract vault whatever the policy: it can only pay out through its own forward route", () => {
    expect(chooseDelivery(buy(COLD, "direct_or_defer"), wallet, true).mode).toBe("forward");
    expect(chooseDelivery(buy(COLD, "direct_or_forward"), wallet, true).mode).toBe("forward");
  });
});

describe("a direct buy", () => {
  it("pays the recipient in the swap: A loses only the input and the fee, B gets the asset, and no forward exists anywhere", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct() });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    expect(e!.toAddress).toBe(COLD);
    expect(app.store.getExecution(e!.id)!.params.delivery).toBe("direct_or_defer");
    const nativeBefore = await balance(w.address, NATIVE);

    const done = await app.executor.drive(e!.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(done.delivery).toBe("direct");
    const swap = decoded(done);
    expect(swap.to).toBe(COLD); // the decoded destination of what was signed
    expect(swap.signer).toBe(w.address);
    expect(swap.record).toMatchObject({ delivery: "direct", recipient: COLD });
    expect(BigInt(swap.minOut)).toBeGreaterThan(0n);

    expect(await balance(COLD, mBTC)).toBe(BigInt(done.actualOut!));
    expect(BigInt(done.actualOut!)).toBeGreaterThanOrEqual(BigInt(done.minOut!));
    expect(await balance(w.address, mBTC)).toBe(0n);
    expect(await balance(w.address, NATIVE)).toBe(nativeBefore - BigInt(done.amountIn) - FEE);
    expect(publicExecution(done)).toMatchObject({ delivery: "direct", outMeasured: true, deliveryPolicy: "direct_or_defer" });

    expect(app.store.childExecutions([e!.id])).toEqual([]);
    expect(forwards().total).toBe(0);
    expect(open()).toEqual([]);
    await app.executor.tick();
    expect(forwards().total).toBe(0);
  });

  it("asks the driver for the recipient on every leg of a basket and on a manual buy, and a manual buy without a recipient is what it was", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, {
      destination: direct(),
      items: [
        { token: mBTC, weightBps: 6000 },
        { token: mETH, weightBps: 4000 },
      ],
    });
    const legs = await deposit(w.id, NATIVE, 2n * E18);
    expect(legs).toHaveLength(2);
    const done = [];
    for (const l of legs) done.push(await app.executor.drive(l.id));
    expect(done.map((d) => [d.status, d.delivery])).toEqual([
      ["confirmed", "direct"],
      ["confirmed", "direct"],
    ]);
    expect(await balance(COLD, mBTC)).toBe(BigInt(done[0]!.actualOut!));
    expect(await balance(COLD, mETH)).toBe(BigInt(done[1]!.actualOut!));
    expect(app.chains.mock.swapCalls.every((c) => c.recipient === COLD && c.wallet === w.address)).toBe(true);
    expect(forwards().total).toBe(0);

    const manual = await call<Execution>("POST", "/api/trade/execute", {
      walletId: w.id,
      assetIn: NATIVE,
      assetOut: mBTC,
      amountIn: (E18 / 10n).toString(),
      confirm: true,
      to: COLD,
    });
    expect(manual.status, JSON.stringify(manual.body)).toBe(200);
    const bought = await app.executor.drive(manual.body.id);
    expect(bought).toMatchObject({ kind: "manual_buy", status: "confirmed", delivery: "direct", toAddress: COLD });
    expect(await balance(COLD, mBTC)).toBe(BigInt(done[0]!.actualOut!) + BigInt(bought.actualOut!));
    expect(forwards().total).toBe(0);

    const plain = await call<Execution>("POST", "/api/trade/execute", {
      walletId: w.id,
      assetIn: NATIVE,
      assetOut: mBTC,
      amountIn: (E18 / 10n).toString(),
      confirm: true,
    });
    const kept = await app.executor.drive(plain.body.id);
    expect(kept).toMatchObject({ status: "confirmed", delivery: "none", toAddress: null });
    expect(await balance(w.address, mBTC)).toBe(BigInt(kept.actualOut!));
  });

  it("names the recipient in the quote it asks for, so a venue that builds with the quote builds for that address; never for a forward or a hold", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    const asked: { directDelivery?: boolean; recipient?: string }[] = [];
    const quote = app.chains.mock.quote.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "quote").mockImplementation((req) => (asked.push(req), quote(req)));
    await strategy(w.id, { destination: direct() });
    for (const l of await deposit(w.id, NATIVE, E18)) await app.executor.drive(l.id);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((r) => r.directDelivery === true && r.recipient === COLD)).toBe(true);
    asked.length = 0;
    const other = await setupWallet("Forwarding");
    await strategy(other.id, { destination: direct(COLD, "forward") });
    for (const l of await deposit(other.id, NATIVE, E18)) await app.executor.drive(l.id);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((r) => r.directDelivery !== true && r.recipient === undefined)).toBe(true);
  });

  it("A = B: the buy stays on the wallet and no transfer is made", async () => {
    const w = await setupWallet();
    await toBook(w.address, "Same wallet");
    await strategy(w.id, { destination: direct(w.address) });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const done = await app.executor.drive(e!.id);
    expect(done).toMatchObject({ status: "confirmed", delivery: "none" });
    expect(await balance(w.address, mBTC)).toBe(BigInt(done.actualOut!));
    expect(app.chains.mock.swapCalls.at(-1)!.recipient).toBe(w.address);
    expect(forwards().total).toBe(0);
  });

  it("hold stays hold", async () => {
    const w = await setupWallet();
    await strategy(w.id);
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    expect(e!.toAddress).toBeNull();
    const done = await app.executor.drive(e!.id);
    expect(done).toMatchObject({ status: "confirmed", delivery: "none" });
    expect(await balance(w.address, mBTC)).toBe(BigInt(done.actualOut!));
    expect(forwards().total).toBe(0);
  });

  it("a gas top-up always lands on the wallet, next to direct buys of the same batch", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct() });
    app.store.updateSettings({ gasReserve: { ...app.store.getSettings().gasReserve, mock: (2n * E18).toString() } }); // holds 1 MOCK < 2
    const legs = await deposit(w.id, mUSD, 5_000n * 10n ** 6n);
    const topUp = legs.find((l) => l.kind === "gas_topup")!;
    const buy = legs.find((l) => l.kind === "auto_buy")!;
    expect(topUp.toAddress).toBeNull();
    const nativeBefore = await balance(w.address, NATIVE);
    expect(await app.executor.drive(topUp.id)).toMatchObject({ status: "confirmed", delivery: "none" });
    expect(await balance(w.address, NATIVE)).toBeGreaterThan(nativeBefore);
    expect(await balance(COLD, NATIVE)).toBe(0n);
    expect(await app.executor.drive(buy.id)).toMatchObject({ status: "confirmed", delivery: "direct" });
    expect(forwards().total).toBe(0);
  });

  it("parallel buys on two wallets into one recipient: every buy counted once, nothing forwarded", async () => {
    const w1 = await setupWallet("One");
    const w2 = await setupWallet("Two");
    await toBook(COLD);
    await strategy(w1.id, {
      name: "One",
      destination: direct(),
      items: [
        { token: mBTC, weightBps: 5000 },
        { token: mETH, weightBps: 5000 },
      ],
    });
    await strategy(w2.id, {
      name: "Two",
      destination: direct(),
      items: [
        { token: mBTC, weightBps: 5000 },
        { token: mETH, weightBps: 5000 },
      ],
    });
    await deposit(w1.id, NATIVE, 2n * E18);
    await deposit(w2.id, NATIVE, 2n * E18);
    expect(open()).toHaveLength(4);
    for (let i = 0; i < 40 && open().length > 0; i++) await Promise.all([app.executor.tick(), app.executor.tick()]);
    const buys = app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).items;
    expect(buys.map((b) => b.status)).toEqual(["confirmed", "confirmed", "confirmed", "confirmed"]);
    expect(new Set(buys.map((b) => b.txHash)).size).toBe(4);
    for (const token of [mBTC, mETH]) {
      expect(await balance(COLD, token)).toBe(buys.filter((b) => b.assetOut === token).reduce((sum, b) => sum + BigInt(b.actualOut!), 0n));
    }
    expect(forwards().total).toBe(0);
  });

  it("a requested recipient is fixed when the buy is planned, not looked up later", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await toBook(OTHER_COLD, "Other cold");
    const s = await strategy(w.id, { destination: direct() });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    // The owner points the strategy elsewhere while the buy waits: the buy is never redirected. It was planned for the old
    // recipient, so it is retired before signing (replan.ts) and its money goes back to the pot; nothing reaches either address.
    const edit = await call("PUT", `/api/strategies/${s.id}`, { ...s, destination: direct(OTHER_COLD) });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    const done = await app.executor.drive(e!.id);
    expect(done).toMatchObject({ status: "cancelled", toAddress: COLD, txs: [] });
    expect(await balance(COLD, mBTC)).toBe(0n);
    expect(await balance(OTHER_COLD, mBTC)).toBe(0n);
    // The next batch uses the new one, with the returned money.
    const [next] = await deposit(w.id, NATIVE, 2n * E18);
    expect(next!.toAddress).toBe(OTHER_COLD);
    expect(BigInt(next!.amountIn)).toBeGreaterThan(BigInt(e!.amountIn));
  });
});

describe("a route that can't deliver directly follows the owner's policy", () => {
  const sign = () => vi.spyOn(app.chains.mock, "sign");
  const broadcast = () => vi.spyOn(app.chains.mock, "broadcast");

  it("direct_or_forward buys to the wallet and forwards exactly once", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct(COLD, "direct_or_forward") });
    app.chains.mock.directUnsupported.add(mBTC);
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const signed = sign();
    const done = await app.executor.drive(e!.id);
    expect(done).toMatchObject({ status: "confirmed", delivery: "forward" });
    expect(signed).toHaveBeenCalledTimes(1); // the direct attempt built nothing: only the fallback swap was signed
    expect(app.chains.mock.swapCalls.slice(-2).map((c) => c.recipient)).toEqual([COLD, w.address]);
    expect(decoded(done).to).toBe(w.address);
    const [child, ...rest] = app.store.childExecutions([e!.id]);
    expect(rest).toEqual([]);
    expect(child).toMatchObject({ kind: "forward", toAddress: COLD, amountIn: done.actualOut });
    expect(await app.executor.drive(child!.id)).toMatchObject({ status: "confirmed" });
    expect(await balance(COLD, mBTC)).toBe(BigInt(done.actualOut!));
  });

  it("the quote asked again for the fallback names no recipient: a transaction built for the recipient is not what a buy to the wallet signs", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct(COLD, "direct_or_forward") });
    app.chains.mock.directUnsupported.add(mBTC);
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const asked: { directDelivery?: boolean; recipient?: string }[] = [];
    const quote = app.chains.mock.quote.bind(app.chains.mock);
    // Every quote is already six seconds old, so each step asks again.
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => (asked.push(req), { ...(await quote(req)), quotedAt: Date.now() - 6_000 }));
    expect(await app.executor.drive(e!.id)).toMatchObject({ status: "confirmed", delivery: "forward" });
    expect(asked.length).toBeGreaterThanOrEqual(3);
    expect(asked.slice(0, 2).every((r) => r.recipient === COLD)).toBe(true);
    expect(asked.at(-1)).toMatchObject({ directDelivery: true });
    expect(asked.at(-1)!.recipient).toBeUndefined();
  });

  describe("the plan remembers how a token's last buy was delivered (evm-cheaper-buys.md, D3)", () => {
    // 10% of a buy for fees. A swap costs 3.8c, so do its approval and the send of the output: a $1 leg pays for two of the three.
    const items = [mBTC, mETH].map((token) => ({ token, weightBps: 5_000 }));
    const drive = async (legs: Execution[]) => Promise.all(legs.map((e) => app.executor.drive(e.id)));
    const start = async (unsupported: boolean) => {
      const w = await setupWallet();
      await toBook(COLD);
      app.chains.mock.sharesApprovals = true;
      if (unsupported) for (const t of [mBTC, mETH]) app.chains.mock.directUnsupported.add(t);
      const s = await strategy(w.id, { destination: direct(COLD, "direct_or_forward"), maxFeePct: 10, triggerAssets: [mUSD], items });
      const first = await deposit(w.id, mUSD, 10_000_000n);
      expect(first).toHaveLength(2);
      for (const e of await drive(first)) expect(e).toMatchObject({ status: "confirmed", delivery: unsupported ? "forward" : "direct" });
      return { w, s, delivered: () => [mBTC, mETH].map((t) => app.store.lastSwapRoutes(s.id, w.id).get(t)?.delivery) };
    };

    it("paid to the recipient: $2 buys both tokens, planned without their sends", async () => {
      const { w, delivered } = await start(false);
      expect(delivered()).toEqual(["direct", "direct"]);
      const legs = await deposit(w.id, mUSD, 2_000_000n);
      expect(legs).toHaveLength(2);
      const approval = vi.spyOn(app.chains.mock, "estimateApprovalFee");
      for (const e of await drive(legs)) expect(e).toMatchObject({ status: "confirmed", delivery: "direct" });
      expect(forwards().total).toBe(0);
      // The leg that sent the approval was checked with the one approval its built transactions held.
      expect(approval.mock.calls.some(([, count]) => count === 1)).toBe(true);
    });

    it("sent on from the wallet: the $2 wait, planned with the sends, as before", async () => {
      const { w, s, delivered } = await start(true);
      expect(delivered()).toEqual(["forward", "forward"]);
      expect(await deposit(w.id, mUSD, 2_000_000n)).toEqual([]);
      expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toMatch(/Accumulating/);
    });

    it("a route that stopped paying the recipient: no leg is signed over the limit, and the next plan counts the sends", async () => {
      const { w, s, delivered } = await start(false);
      for (const t of [mBTC, mETH]) app.chains.mock.directUnsupported.add(t);
      const legs = await deposit(w.id, mUSD, 2_000_000n);
      expect(legs).toHaveLength(2);
      const signed = sign();
      // A swap, an approval and the send are 11c of a $1 leg: the first leg goes back to the pot, and so does the one that waited for its approval.
      for (const e of await drive(legs)) {
        expect(e).toMatchObject({ status: "skipped" });
        expect(e.error).toMatch(/fee .* is too high/);
        expect(app.store.hasReturnedCredit(e.id)).toBe(true);
      }
      expect(signed).not.toHaveBeenCalled();
      expect(delivered()).toEqual(["forward", "forward"]);
      await app.scheduler.tick();
      expect(open()).toEqual([]);
      expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toMatch(/Accumulating|pause|Paused|round/i);
    });

    it("a buy refused before its swap was built teaches the plan nothing about its delivery", async () => {
      const w = await setupWallet();
      await toBook(COLD);
      app.chains.mock.sharesApprovals = true;
      const s = await strategy(w.id, { destination: direct(COLD, "direct_or_forward"), maxFeePct: 10, triggerAssets: [mUSD] });
      const [e] = await deposit(w.id, mUSD, 2_000_000n);
      app.chains.mock.feeMultiplier = 10n; // the fee rose tenfold since the plan: refused at the first look, nothing built
      expect(await app.executor.drive(e!.id)).toMatchObject({ status: "skipped" });
      const route = app.store.lastSwapRoutes(s.id, w.id).get(mBTC);
      expect(route?.router).toBeDefined();
      expect(route?.delivery).toBeUndefined();
    });

    it("is believed for six hours, like the gas of the route", async () => {
      const { w, delivered } = await start(false);
      app.store.db.prepare("UPDATE executions SET updated_at = ?").run(new Date(Date.now() - 7 * 3_600_000).toISOString());
      expect(delivered()).toEqual([undefined, undefined]);
      expect(await deposit(w.id, mUSD, 2_000_000n)).toEqual([]);
    });
  });

  it("the fallback's forward counts against the strategy's fee limit: too dear, the money goes back to the pot unsigned", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    const s = await strategy(w.id, { destination: direct(COLD, "direct_or_forward"), maxFeePct: 10, triggerAssets: [NATIVE] });
    app.chains.mock.directUnsupported.add(mBTC);
    const [e] = await deposit(w.id, NATIVE, E18 / 600n); // about $1
    expect(e).toBeDefined();
    app.chains.mock.feeMultiplier = 2n; // the fee doubled since planning: one swap still passes (7.6c of 10c), swap + forward does not
    const signed = sign();
    const done = await app.executor.drive(e!.id);
    expect(done.status).toBe("skipped");
    expect(done.error).toMatch(/fee ~\$0\.15 is too high/);
    expect(signed).not.toHaveBeenCalled();
    expect(app.store.hasReturnedCredit(e!.id)).toBe(true);
    expect(app.store.openCredits(s.id)).toHaveLength(1);
    expect(forwards().total).toBe(0);
  });

  it("direct_or_defer keeps the money in the pot, signs nothing, and does the same on every retry", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    const s = await strategy(w.id, { destination: direct(COLD, "direct_or_defer") });
    app.chains.mock.directUnsupported.add(mBTC);
    const signed = sign();
    const sent = broadcast();
    const [first] = await deposit(w.id, NATIVE, 2n * E18);

    // a transient failure first: the retry meets the same policy
    vi.spyOn(app.chains.mock, "quote").mockRejectedValueOnce(new Error("rpc timeout"));
    const done = await app.executor.drive(first!.id);
    expect(done.status).toBe("skipped");
    expect(done.attempts).toBe(1); // the network failure didn't cost an attempt (it waited for the network instead)
    expect(done.error).toMatch(/direct delivery to 0x1111…1111 isn't available on this route/);
    expect(done.error).toMatch(/returned to the pot/);
    expect(app.store.hasReturnedCredit(first!.id)).toBe(true);
    expect(app.store.openCredits(s.id).reduce((n, c) => n + BigInt(c.amount), 0n)).toBe(BigInt(first!.amountIn));
    expect((await call("POST", `/api/executions/${first!.id}/retry`)).status).toBe(409); // the money is in the pot: retrying would pay twice

    // the pot is spent again after the pause: the same decision, still nothing signed
    app.store.setKv(`cooldown:${s.id}`, { until: 0, reason: "" });
    await app.scheduler.tick();
    const [again] = open();
    expect(again).toBeDefined();
    expect((await app.executor.drive(again!.id)).status).toBe("skipped");

    expect(signed).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
    expect(forwards().total).toBe(0);
    expect(await balance(COLD, mBTC)).toBe(0n);
    expect(await balance(w.address, mBTC)).toBe(0n);

    // the owner allows a forward: the very same pot is then bought, to the wallet, and sent on
    const edit = await call("PUT", `/api/strategies/${s.id}`, { ...app.store.getStrategy(s.id), destination: direct(COLD, "direct_or_forward") });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    app.store.setKv(`cooldown:${s.id}`, { until: 0, reason: "" });
    await app.scheduler.tick();
    const [fallback] = open();
    expect(await app.executor.drive(fallback!.id)).toMatchObject({ status: "confirmed", delivery: "forward" });
    expect(app.store.childExecutions([fallback!.id])).toHaveLength(1);
  });

  it("a manual buy that can't be paid directly is refused, never forwarded", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    app.chains.mock.directUnsupported.add(mBTC);
    const signed = sign();
    const res = await call<Execution>("POST", "/api/trade/execute", {
      walletId: w.id,
      assetIn: NATIVE,
      assetOut: mBTC,
      amountIn: (E18 / 10n).toString(),
      confirm: true,
      to: COLD,
    });
    const done = await app.executor.drive(res.body.id);
    expect(done.status).toBe("skipped");
    expect(done.error).toMatch(/direct delivery/);
    expect(signed).not.toHaveBeenCalled();
    expect(forwards().total).toBe(0);
  });
});

describe("a V3 route that can't pay the recipient", () => {
  const sign = () => vi.spyOn(app.chains.mock, "sign");
  const WHY = "uniswap-v3 can't prove the recipient receives the full amount: the token can change its own transfer rules";
  /** The simulator answers like a chain with both router kinds: V3 first, V2 when asked for V2 only; only V3 refuses to pay a third party. */
  const routerKinds = (opts: { v2?: false | { priceImpactBps: number } } = {}) => {
    const quote = app.chains.mock.quote.bind(app.chains.mock);
    const build = app.chains.mock.buildSwap.bind(app.chains.mock);
    const asked: unknown[] = [];
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => {
      asked.push(req.dexes);
      const onlyV2 = req.dexes !== undefined && req.dexes.every((d) => d.endsWith("-v2"));
      if (onlyV2 && opts.v2 === false) throw new Error("No supported DEX on the simulator for: uniswap-v2");
      const q = await quote(req);
      return onlyV2
        ? { ...q, dex: "uniswap-v2", venues: ["uniswap-v2"], ...(opts.v2 ? { priceImpactBps: opts.v2.priceImpactBps } : {}) }
        : { ...q, dex: "uniswap-v3", venues: ["uniswap-v3"] };
    });
    vi.spyOn(app.chains.mock, "buildSwap").mockImplementation(async (q, wallet, recipient, o) => {
      if (recipient.toLowerCase() !== wallet.toLowerCase() && q.dex === "uniswap-v3") throw new DirectUnsupportedError(WHY);
      return build(q, wallet, recipient, o);
    });
    return asked;
  };

  it("is quoted again through V2, which can: the recipient is paid directly instead of the token never being bought", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct() }); // direct_or_defer: never forwards
    const asked = routerKinds();
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const done = await app.executor.drive(e!.id);
    expect(done).toMatchObject({ status: "confirmed", delivery: "direct", dex: "uniswap-v2" });
    expect(asked.at(-1)).toEqual(["uniswap-v2", "pancake-v2"]);
    expect(await balance(COLD, mBTC)).toBe(BigInt(done.actualOut!));
    expect(forwards().total).toBe(0);
  });

  it("the V2 route keeps the venues left out, is named when it is refused, and is held to our own prices", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct() });
    routerKinds();
    const quoted = vi.mocked(app.chains.mock.quote);
    avoidVenues(app.store, "mock", mBTC, ["pancake-v2"]);
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    vi.spyOn(app.chains.mock, "simulate").mockResolvedValue({
      ok: false,
      error: "x",
      fee: null,
      amountOut: null,
      failure: { programId: null, code: null, instruction: null, name: null, kind: "route" },
    });
    await app.executor.drive(e!.id, 1);
    expect(quoted.mock.calls.at(-1)![0]).toMatchObject({ dexes: ["uniswap-v2", "pancake-v2"], excludeVenues: ["pancake-v2"] });
    expect(avoidedVenues(app.store, "mock", mBTC).sort()).toEqual(["pancake-v2", "uniswap-v2"]);
    app.store.db.exec("DELETE FROM settings WHERE key LIKE 'route-avoid:%'");
  });

  it("a V2 route that pays half is not taken, whatever impact it reports", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct() });
    routerKinds();
    const real = vi.mocked(app.chains.mock.quote).getMockImplementation()!;
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => {
      const q = await real(req);
      return q.dex === "uniswap-v2" ? { ...q, expectedOut: q.expectedOut / 2n, minOut: q.minOut / 2n, priceImpactBps: 0 } : q;
    });
    const signed = sign();
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const done = await app.executor.drive(e!.id);
    expect(done.status).toBe("skipped");
    expect(signed).not.toHaveBeenCalled();
  });

  it("is not re-quoted when the owner pinned a DEX, and the policy applies as before", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    const asked = routerKinds();
    const res = await call<Execution>("POST", "/api/trade/execute", {
      walletId: w.id,
      assetIn: NATIVE,
      assetOut: mBTC,
      amountIn: (E18 / 10n).toString(),
      confirm: true,
      to: COLD,
      dex: "uniswap-v3",
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const signed = sign();
    const done = await app.executor.drive(res.body.id);
    expect(done.status).toBe("skipped");
    expect(asked.some((d) => Array.isArray(d) && d.every((x) => String(x).endsWith("-v2")))).toBe(false);
    expect(signed).not.toHaveBeenCalled();
  });

  it("with no V2 pool, or one that fails the normal guards, still waits (unsigned) and the strategy says why", async () => {
    const first = await setupWallet();
    await toBook(COLD);
    for (const v2 of [false, { priceImpactBps: 9_000 }] as const) {
      const w = v2 === false ? first : await setupWallet("Second");
      const s = await strategy(w.id, { destination: direct() });
      routerKinds({ v2 });
      const [e] = await deposit(w.id, NATIVE, 2n * E18);
      const signed = sign();
      const done = await app.executor.drive(e!.id);
      expect(done.status, JSON.stringify(v2)).toBe("skipped");
      expect(done.error).toMatch(/can't prove the recipient receives the full amount/);
      expect(signed).not.toHaveBeenCalled();
      expect(app.store.hasReturnedCredit(e!.id)).toBe(true);
      await app.scheduler.tick();
      const state = (await call<Strategy>("GET", `/api/strategies/${s.id}`)).body.state;
      expect(state.waitingReason, JSON.stringify(v2)).toMatch(/can't prove the recipient receives the full amount/);
      vi.restoreAllMocks();
    }
  });

  it("is shown in the preview as waiting with its reason, unless a V2 route can pay", async () => {
    const w = await setupWallet();
    await toBook(COLD, "Ledger");
    const s = await strategy(w.id, { destination: direct(), schedule: { mode: "interval", every: "week", atUtc: "12:00", weekday: 1 } });
    await deposit(w.id, NATIVE, 2n * E18);
    type Preview = { legs: { directBlocked?: string | null }[] };
    routerKinds({ v2: false });
    const blocked = await call<Preview>("POST", `/api/strategies/${s.id}/preview`);
    expect(blocked.status, JSON.stringify(blocked.body)).toBe(200);
    expect(blocked.body.legs[0]!.directBlocked).toMatch(/can't prove the recipient receives the full amount/);
    vi.restoreAllMocks();
    routerKinds();
    const fine = await call<Preview>("POST", `/api/strategies/${s.id}/preview`);
    expect(fine.body.legs[0]!.directBlocked ?? null).toBeNull();
  });
});

describe("the recipient is checked again before anything is signed", () => {
  it("an auto buy whose recipient left the address book is returned to the pot, unsigned", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    const s = await strategy(w.id, { destination: direct() });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    app.store.setKv(BOOK_KEY, []); // revoked after the buy was planned
    const signed = vi.spyOn(app.chains.mock, "sign");
    const done = await app.executor.drive(e!.id);
    expect(done.status).toBe("skipped");
    expect(done.error).toMatch(/no longer in the address book/);
    expect(signed).not.toHaveBeenCalled();
    expect(app.store.openCredits(s.id)).toHaveLength(1);
  });

  it("revoked in the moment between simulation and signature: the key is not used", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct() });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const simulate = app.chains.mock.simulate.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "simulate").mockImplementation(async (tx, wallet) => {
      const result = await simulate(tx, wallet);
      app.store.setKv(BOOK_KEY, []); // the owner removes the address while the last checks run
      return result;
    });
    const signed = vi.spyOn(app.chains.mock, "sign");
    const sent = vi.spyOn(app.chains.mock, "broadcast");
    const done = await app.executor.drive(e!.id);
    expect(done.status).toBe("skipped");
    expect(done.error).toMatch(/no longer in the address book/);
    expect(signed).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
    expect(await balance(COLD, mBTC)).toBe(0n);
  });

  it("a manual buy to a revoked address fails without signing", async () => {
    const w = await setupWallet();
    const id = await toBook(COLD);
    // queued as the manual-trade route queues it (the route would also start the executor at once)
    const queued = app.store.insertExecution({
      kind: "manual_buy",
      mode: "paper",
      status: "pending",
      chain: "mock",
      walletId: w.id,
      depositId: null,
      strategyId: null,
      parentId: null,
      assetIn: NATIVE,
      assetOut: mBTC,
      amountIn: (E18 / 10n).toString(),
      toAddress: COLD,
      params: { delivery: "direct_or_defer" },
    })!;
    expect((await call("DELETE", `/api/address-book/${id}`)).status).toBe(200);
    const signed = vi.spyOn(app.chains.mock, "sign");
    const done = await app.executor.drive(queued.id);
    expect(done.status).toBe("failed");
    expect(done.error).toMatch(/no longer in the address book/);
    expect(signed).not.toHaveBeenCalled();
  });

  it("a swap that pays someone other than the chosen recipient is never signed", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct() });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const build = app.chains.mock.buildSwap.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "buildSwap").mockImplementation(async (quote, wallet, recipient, opts) => {
      const txs = await build(quote, wallet, recipient, opts);
      return txs.map((t) => (t.label === "swap" ? { ...t, recipient: OTHER_COLD, payload: { ...(t.payload as object), to: OTHER_COLD } } : t));
    });
    const signed = vi.spyOn(app.chains.mock, "sign");
    const done = await app.executor.drive(e!.id);
    expect(done.status).toBe("failed");
    expect(done.error).toMatch(/would pay 0x2222222222222222222222222222222222222222, not 0x1111111111111111111111111111111111111111/);
    expect(signed).not.toHaveBeenCalled();
    expect(await balance(OTHER_COLD, mBTC)).toBe(0n);
  });

  it("a direct swap that doesn't say who it pays is never signed: no recipient is not a pass", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct() });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const build = app.chains.mock.buildSwap.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "buildSwap").mockImplementation(async (quote, wallet, recipient, opts) => {
      const txs = await build(quote, wallet, recipient, opts);
      return txs.map(({ recipient: _dropped, ...t }) => t);
    });
    const signed = vi.spyOn(app.chains.mock, "sign");
    const sent = vi.spyOn(app.chains.mock, "broadcast");
    const done = await app.executor.drive(e!.id);
    expect(done.status).toBe("failed");
    expect(done.error).toMatch(/doesn't say who it pays/);
    expect(signed).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
    expect(await balance(COLD, mBTC)).toBe(0n);
  });

  it("the recipient's token account is not opened for an address that left the book while the preparation was simulated", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    const s = await strategy(w.id, { destination: direct() });
    app.chains.mock.recipientSetup.add(COLD);
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const simulate = app.chains.mock.simulate.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "simulate").mockImplementation(async (tx, wallet) => {
      const result = await simulate(tx, wallet);
      app.store.setKv(BOOK_KEY, []); // the owner removes the address while the last checks of the preparation run
      return result;
    });
    const signed = vi.spyOn(app.chains.mock, "sign");
    const sent = vi.spyOn(app.chains.mock, "broadcast");
    const done = await app.executor.drive(e!.id);
    expect(done.status).toBe("skipped");
    expect(done.error).toMatch(/no longer in the address book/);
    expect(signed).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
    expect(done.txs).toHaveLength(0);
    expect(app.store.openCredits(s.id)).toHaveLength(1);
  });
});

describe("restarts", () => {
  it("before signing: the buy is quoted again and still pays the recipient directly", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct() });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    app.store.updateExecution(e!.id, { status: "simulated", delivery: "direct" }); // stopped after the quote, before the key was used
    const restarted = newExecutor();
    restarted.recover();
    expect(app.store.getExecution(e!.id)).toMatchObject({ status: "pending", error: "Restarted before signing; re-quoting" });
    const signed = vi.spyOn(app.chains.mock, "sign");
    const done = await restarted.drive(e!.id);
    expect(done).toMatchObject({ status: "confirmed", delivery: "direct" });
    expect(signed).toHaveBeenCalledTimes(1);
    expect(await balance(COLD, mBTC)).toBe(BigInt(done.actualOut!));
    expect(forwards().total).toBe(0);
  });

  it("after broadcast: the new process confirms the same transaction, measures it at the recipient and creates no forward", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct() });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const sent = await app.executor.drive(e!.id, 1);
    expect(sent.status).toBe("submitted");
    const hash = sent.txHash;
    const restarted = newExecutor();
    restarted.recover();
    const signed = vi.spyOn(app.chains.mock, "sign");
    const done = await restarted.drive(e!.id);
    expect(done).toMatchObject({ status: "confirmed", delivery: "direct", txHash: hash });
    expect(signed).not.toHaveBeenCalled();
    expect(BigInt(done.actualOut!)).toBe(await balance(COLD, mBTC));
    expect(app.store.childExecutions([e!.id])).toEqual([]);
    expect(forwards().total).toBe(0);
  });

  it("a transaction is read by the mode it was signed with, even when a later attempt chose another", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct(COLD, "direct_or_forward") });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    await app.executor.drive(e!.id, 1);
    app.store.updateExecution(e!.id, { delivery: "forward" }); // e.g. a later re-prepare after the first tx looked expired
    const done = await app.executor.drive(e!.id);
    expect(done).toMatchObject({ status: "confirmed", delivery: "direct" });
    expect(BigInt(done.actualOut!)).toBe(await balance(COLD, mBTC)); // measured where the signed tx paid, not at the wallet
    expect(forwards().total).toBe(0);
  });

  it("a signed transaction that hasn't gone out yet stays what it was: the same recipient when it is finally sent", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct() });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    vi.spyOn(app.chains.mock, "broadcast").mockRejectedValueOnce(new Error("socket hang up"));
    await app.executor.drive(e!.id, 1);
    expect(app.store.getExecution(e!.id)!.status).toBe("signed");
    app.store.setKv(BOOK_KEY, []); // revoked now: what is signed is never re-routed, and nothing new is signed
    const signed = vi.spyOn(app.chains.mock, "sign");
    const done = await newExecutor().drive(e!.id);
    expect(done).toMatchObject({ status: "confirmed", delivery: "direct" });
    expect(signed).not.toHaveBeenCalled();
    expect(await balance(COLD, mBTC)).toBe(BigInt(done.actualOut!));
  });
});

describe("records from before direct delivery keep their meaning", () => {
  it("a stored strategy without a policy buys to the wallet and forwards, exactly once", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    const s = await strategy(w.id, { destination: { mode: "forward", address: COLD } }); // no delivery: the zod default is forward
    app.store.db.prepare("UPDATE strategies SET config = json_remove(config, '$.destination.delivery') WHERE id = ?").run(s.id);
    expect(app.store.getStrategy(s.id)!.destination).toEqual({ mode: "forward", address: COLD, delivery: "forward" });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    expect(app.store.getExecution(e!.id)!.params.delivery).toBe("forward");
    const done = await app.executor.drive(e!.id);
    expect(done).toMatchObject({ status: "confirmed", delivery: "forward" });
    expect(await balance(w.address, mBTC)).toBe(BigInt(done.actualOut!));
    const children = app.store.childExecutions([e!.id]);
    expect(children).toHaveLength(1);
    expect(await app.executor.drive(children[0]!.id)).toMatchObject({ status: "confirmed" });
    expect(await balance(COLD, mBTC)).toBe(BigInt(done.actualOut!));
  });

  it("a second forward child for the same buy is impossible", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct(COLD, "forward") });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const done = await app.executor.drive(e!.id);
    const [child] = app.store.childExecutions([e!.id]);
    expect(child).toBeDefined();
    const again = app.store.insertExecution({
      kind: "forward",
      mode: done.mode,
      status: "pending",
      chain: "mock",
      walletId: w.id,
      depositId: null,
      strategyId: done.strategyId,
      parentId: e!.id,
      assetIn: mBTC,
      assetOut: null,
      amountIn: done.actualOut!,
      toAddress: COLD,
    });
    expect(again).toBeNull();
    expect(app.store.childExecutions([e!.id])).toHaveLength(1);
  });

  it("an unfinished buy of the old version (no mode stored) is forwarded when it lands, as it always was", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    const s = await strategy(w.id, { destination: direct(COLD, "forward") });
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    await app.executor.drive(e!.id, 1);
    // what the old engine left behind: no delivery column, no mode on the transaction
    const row = app.store.getExecution(e!.id)!;
    const txs = row.txs.map(({ delivery: _d, recipient: _r, ...rest }) => rest);
    app.store.db.prepare("UPDATE executions SET delivery = NULL, txs = ? WHERE id = ?").run(JSON.stringify(txs), e!.id);
    const done = await newExecutor().drive(e!.id);
    expect(done.status).toBe("confirmed");
    expect(done.delivery).toBeNull();
    const children = app.store.childExecutions([e!.id]);
    expect(children).toHaveLength(1);
    expect(children[0]).toMatchObject({ kind: "forward", toAddress: COLD, amountIn: done.actualOut });
    expect(s.destination).toMatchObject({ delivery: "forward" });
  });

  it("a buy queued by the old version is planned as a forward and the pending forward after it still goes out", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    const s = await strategy(w.id, { destination: direct(COLD, "forward") });
    const legacy = app.store.insertExecution({
      kind: "auto_buy",
      mode: "paper",
      status: "pending",
      chain: "mock",
      walletId: w.id,
      depositId: null,
      strategyId: s.id,
      parentId: null,
      assetIn: NATIVE,
      assetOut: mBTC,
      amountIn: E18.toString(),
      toAddress: COLD,
      params: {},
    })!;
    expect(legacy.delivery).toBeNull();
    const done = await app.executor.drive(legacy.id);
    expect(done).toMatchObject({ status: "confirmed", delivery: "forward" });
    const [child] = app.store.childExecutions([legacy.id]);
    expect(child).toMatchObject({ kind: "forward", status: "pending" });
    expect(await newExecutor().drive(child!.id)).toMatchObject({ status: "confirmed" });
    expect(await balance(COLD, mBTC)).toBe(BigInt(done.actualOut!));
  });

  it("the activity trace reads a legacy forward as before, and a direct buy as delivered with no forward", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, {
      destination: direct(COLD, "direct_or_defer"),
      items: [
        { token: mBTC, weightBps: 5000 },
        { token: mETH, weightBps: 5000 },
      ],
    });
    const legs = await deposit(w.id, NATIVE, 2n * E18);
    for (const l of legs) await app.executor.drive(l.id);
    const batchId = legs[0]!.batchId!;
    const trace = await call<{ legs: { delivery: { mode: string; state: string; measured?: boolean | null; execution: unknown } }[] }>(
      "GET",
      `/api/activity/trace/${batchId}`,
    );
    expect(trace.status).toBe(200);
    expect(trace.body.legs.map((l) => [l.delivery.mode, l.delivery.state, l.delivery.measured, l.delivery.execution])).toEqual([
      ["direct", "delivered", true, null],
      ["direct", "delivered", true, null],
    ]);
    const feed = await call<{ items: { kind: string; batch?: { delivery: { mode: string; direct?: number; delivered: number } } }[] }>(
      "GET",
      "/api/activity/feed?type=all",
    );
    expect(feed.body.items.find((i) => i.kind === "batch")!.batch!.delivery).toMatchObject({ mode: "direct", direct: 2, delivered: 2 });
  });
});

describe("own deliveries are not deposits", () => {
  it("a direct buy landing on a watched recipient is stored as ignored and starts no chain of buys; a third party's deposit still does", async () => {
    const a = await setupWallet("Spending");
    const b = await setupWallet("Cold, also watched");
    await toBook(b.address, "Cold");
    await strategy(a.id, { destination: direct(b.address) });
    // B has a strategy of its own that would invest anything arriving there
    const bStrategy = await strategy(b.id, { name: "On B", items: [{ token: mETH, weightBps: 10_000 }] });

    const [buy] = await deposit(a.id, NATIVE, 2n * E18);
    const done = await app.executor.drive(buy!.id);
    expect(done).toMatchObject({ status: "confirmed", delivery: "direct" });
    expect(await balance(b.address, mBTC)).toBe(BigInt(done.actualOut!));

    await app.monitor.tick("mock");
    await app.scheduler.tick();
    const seen = app.store.db.prepare("SELECT status, note, asset FROM deposits WHERE wallet_id = ? AND tx_hash = ?").all(b.id, done.txHash) as {
      status: string;
      note: string;
      asset: string;
    }[];
    expect(seen).toEqual([{ status: "ignored", note: "Delivered by your own buy; not a deposit", asset: mBTC }]);
    expect(app.store.openCredits(bStrategy.id)).toHaveLength(0);
    expect(app.store.listExecutions({ strategyId: bStrategy.id, limit: 10, offset: 0 }).total).toBe(0);

    // a real deposit from outside is unchanged
    app.chains.mock.injectDeposit(b.address, mUSD, 100n * 10n ** 6n);
    await app.monitor.tick("mock");
    expect(app.store.openCredits(bStrategy.id)).toHaveLength(1);
  });

  it("a forward from the spending wallet is not a deposit on the receiving one either", async () => {
    const a = await setupWallet("Spending");
    const b = await setupWallet("Cold, also watched");
    await toBook(b.address, "Cold");
    await strategy(a.id, { destination: direct(b.address, "forward") });
    const bStrategy = await strategy(b.id, { name: "On B", items: [{ token: mETH, weightBps: 10_000 }] });
    const [buy] = await deposit(a.id, NATIVE, 2n * E18);
    await app.executor.drive(buy!.id);
    const [child] = app.store.childExecutions([buy!.id]);
    expect((await app.executor.drive(child!.id)).status).toBe("confirmed");
    await app.monitor.tick("mock");
    expect(app.store.openCredits(bStrategy.id)).toHaveLength(0);
    expect(
      (
        app.store.db.prepare("SELECT status FROM deposits WHERE wallet_id = ? AND tx_hash = ?").get(b.id, app.store.getExecution(child!.id)!.txHash) as {
          status: string;
        }
      ).status,
    ).toBe("ignored");
  });

  it("a sweep from a wallet no strategy uses is a deposit for the strategy whose wallet it reaches", async () => {
    // The panel's Sweep is a withdrawal between own wallets: unlike a buy or a forward, it is the owner's own move, and
    // the strategy on the receiving address invests it.
    const spare = await setupWallet("No strategy here");
    const target = await setupWallet("Strategy wallet");
    const running = await strategy(target.id, { name: "Running", items: [{ token: mETH, weightBps: 10_000 }] });
    app.chains.mock.injectDeposit(spare.address, mUSD, 100n * 10n ** 6n);
    await app.monitor.tick("mock");
    expect(app.store.openCredits(running.id)).toHaveLength(0);

    const sweep = await call<Execution>("POST", "/api/withdraw", { walletId: spare.id, asset: mUSD, amount: "100000000", to: target.address, confirm: true });
    expect(sweep.status, JSON.stringify(sweep.body)).toBe(200);
    const done = await app.executor.drive(sweep.body.id);
    expect(done.status).toBe("confirmed");
    expect(await balance(target.address, mUSD)).toBe(100n * 10n ** 6n);

    await app.monitor.tick("mock");
    const seen = app.store.db
      .prepare("SELECT status, from_address AS fromAddress FROM deposits WHERE wallet_id = ? AND tx_hash = ?")
      .all(target.id, done.txHash);
    expect(seen).toEqual([{ status: "confirmed", fromAddress: spare.address }]);
    expect(app.store.openCredits(running.id).map((c) => [c.asset, c.amount])).toEqual([[mUSD, "100000000"]]);
  });

  it("finds our transaction by any of its hashes, including an earlier attempt", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct() });
    const [buy] = await deposit(w.id, mUSD, 1_000n * 10n ** 6n);
    const done = await app.executor.drive(buy!.id);
    const approve = done.txs.find((t) => t.label === "approve")!;
    const swap = done.txs.find((t) => t.label === "swap")!;
    expect(app.store.executionByTxHash("mock", swap.signed.hash)?.id).toBe(buy!.id); // the indexed latest hash
    expect(app.store.executionByTxHash("mock", approve.signed.hash)?.id).toBe(buy!.id); // an earlier tx of the same buy
    expect(app.store.executionByTxHash("mock", `0x${"ab".repeat(32)}`)).toBeNull();
  });
});

describe("a closed strategy's funds", () => {
  it("stay on its wallet with the key, fund nothing that arrives there later, and can be swept to another strategy", async () => {
    // The panel asks the owner what to do with them (sweep, or keep them unassigned) and relies on exactly this.
    const old = await setupWallet("Old strategy");
    const target = await setupWallet("Strategy wallet");
    const gone = await strategy(old.id, { name: "Gone" });
    const running = await strategy(target.id, { name: "Running", items: [{ token: mETH, weightBps: 10_000 }] });
    app.chains.mock.injectDeposit(old.address, mUSD, 100n * 10n ** 6n);
    await app.monitor.tick("mock");
    expect(app.store.openCredits(gone.id)).toHaveLength(1);

    // Deleting would erase its history: it is closed instead, its pot released (the money stays on its wallet).
    expect((await call("DELETE", `/api/strategies/${gone.id}`)).status).toBe(409);
    expect((await call("POST", `/api/strategies/${gone.id}/close`, { pot: { action: "release" }, confirm: "CLOSE STRATEGY" })).status).toBe(200);
    expect((await call<Strategy[]>("GET", "/api/strategies")).body.map((s) => [s.walletId, s.lifecycle])).toEqual([
      [old.id, "archived"],
      [target.id, "active"],
    ]);
    expect((await call<Wallet[]>("GET", "/api/wallets")).body.find((w) => w.id === old.id)).toMatchObject({
      address: old.address,
      hasKey: true,
      enabled: true,
    });
    expect(await balance(old.address, mUSD)).toBe(100n * 10n ** 6n);

    // Unassigned: a deposit is still recorded, but no strategy is credited and nothing is bought.
    app.chains.mock.injectDeposit(old.address, mUSD, 50n * 10n ** 6n);
    await app.monitor.tick("mock");
    await app.scheduler.tick();
    const later = app.store.db
      .prepare(
        "SELECT d.status, COUNT(c.id) AS credits FROM deposits d LEFT JOIN credits c ON c.deposit_id = d.id WHERE d.wallet_id = ? AND d.asset = ? GROUP BY d.id ORDER BY d.detected_at",
      )
      .all(old.id, mUSD);
    expect(later).toEqual([
      { status: "confirmed", credits: 1 }, // the closed strategy's own history, released
      { status: "confirmed", credits: 0 },
    ]);
    expect(app.store.listExecutions({ walletId: old.id, limit: 10, offset: 0 }).total).toBe(0);

    const sweep = await call<Execution>("POST", "/api/withdraw", { walletId: old.id, asset: mUSD, amount: "150000000", to: target.address, confirm: true });
    expect(sweep.status, JSON.stringify(sweep.body)).toBe(200);
    expect((await app.executor.drive(sweep.body.id)).status).toBe("confirmed");
    await app.monitor.tick("mock");
    expect(app.store.openCredits(running.id).map((c) => [c.asset, c.amount])).toEqual([[mUSD, "150000000"]]);
  });
});

describe("preparing the recipient's account first", () => {
  it("goes back to quoting after the preparation lands, and keeps rent apart from fees", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct() });
    app.chains.mock.recipientSetup.add(COLD);
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const nativeBefore = await balance(w.address, NATIVE);
    const done = await app.executor.drive(e!.id);
    expect(done).toMatchObject({ status: "confirmed", delivery: "direct" });
    expect(done.txs.map((t) => [t.label, t.state])).toEqual([
      ["create-account", "confirmed"],
      ["swap", "confirmed"],
    ]);
    expect(done.params.requotes).toBe(1);
    expect(app.chains.mock.swapCalls.filter((c) => c.recipient === COLD)).toHaveLength(2); // built, prepared, built again
    const view = publicExecution(done);
    expect(view.rentNative).toBe(MOCK_ACCOUNT_RENT.toString());
    expect(view.feeNative).toBe((2n * FEE).toString()); // two transactions' fees; the rent is not among them
    expect(await balance(w.address, NATIVE)).toBe(nativeBefore - BigInt(done.amountIn) - 2n * FEE - MOCK_ACCOUNT_RENT);
    expect(await balance(COLD, mBTC)).toBe(BigInt(done.actualOut!));
    expect(forwards().total).toBe(0);
  });

  it("keeps the rent out of the fee share: a small buy whose account costs more than the fee limit still goes through", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct(), maxFeePct: 2, triggerAssets: [NATIVE] });
    app.chains.mock.recipientSetup.add(COLD);
    const [e] = await deposit(w.id, NATIVE, (15n * E18) / 600n); // about $15: $0.60 of rent is 4% of the buy, twice the 2% fee limit
    const done = await app.executor.drive(e!.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(done.txs.map((t) => t.label)).toEqual(["create-account", "swap"]);
    expect(publicExecution(done).rentNative).toBe(MOCK_ACCOUNT_RENT.toString());
    expect(await balance(COLD, mBTC)).toBe(BigInt(done.actualOut!));
  });

  it("still holds the fee itself to the limit when the account is being opened", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    const s = await strategy(w.id, { destination: direct(), maxFeePct: 1, triggerAssets: [NATIVE] });
    app.chains.mock.recipientSetup.add(COLD);
    const [e] = await deposit(w.id, NATIVE, (15n * E18) / 600n); // $15: the swap fee is 0.5% of it when planned
    app.chains.mock.feeMultiplier = 10n; // and 2.5% after the spike, above the 1% limit
    const signed = vi.spyOn(app.chains.mock, "sign");
    const done = await app.executor.drive(e!.id);
    expect(done.status).toBe("skipped");
    expect(done.error).toMatch(/fee ~\$.* is too high/);
    expect(signed).not.toHaveBeenCalled();
    expect(app.store.openCredits(s.id)).toHaveLength(1);
  });

  it("counts the rent against the strategy's max trade: input plus rent stays within it, the rent is taken out of the trade", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct(), maxTradeUsd: 10, maxFeePct: 50, triggerAssets: [NATIVE] });
    app.chains.mock.recipientSetup.add(COLD);
    const [e] = await deposit(w.id, NATIVE, (20n * E18) / 600n);
    const done = await app.executor.drive(e!.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    const rentUsd = (Number(MOCK_ACCOUNT_RENT) / 1e18) * 600;
    expect(done.usdValue! + rentUsd).toBeLessThanOrEqual(10 + 1e-9);
    expect(done.usdValue!).toBeGreaterThan(9); // only the rent was taken out
  });

  it("refuses to open the account when the rent alone doesn't fit under the strategy's max trade: unsigned, back to the pot", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    const s = await strategy(w.id, { destination: direct(), maxTradeUsd: 0.5, maxFeePct: 50, triggerAssets: [NATIVE] });
    app.chains.mock.recipientSetup.add(COLD);
    const [e] = await deposit(w.id, NATIVE, (20n * E18) / 600n);
    const signed = vi.spyOn(app.chains.mock, "sign");
    const done = await app.executor.drive(e!.id);
    expect(done.status).toBe("skipped");
    expect(done.error).toMatch(/rent/i);
    expect(signed).not.toHaveBeenCalled();
    expect(app.store.openCredits(s.id)).toHaveLength(1);
  });

  it("applies the same cap to a manual buy: the global max trade covers the rent too, and a rent that doesn't fit stops it unsigned", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    app.chains.mock.recipientSetup.add(COLD);
    app.store.updateSettings({ globalMaxTradeUsd: 10 });
    const manual = (usd: number) => ({
      walletId: w.id,
      assetIn: NATIVE,
      assetOut: mBTC,
      amountIn: ((BigInt(usd * 100) * E18) / 60_000n).toString(),
      confirm: true,
      to: COLD,
    });
    const res = await call<Execution>("POST", "/api/trade/execute", manual(10));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const done = await app.executor.drive(res.body.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    const rentUsd = (Number(MOCK_ACCOUNT_RENT) / 1e18) * 600;
    expect(done.usdValue! + rentUsd).toBeLessThanOrEqual(10 + 1e-9);

    app.chains.mock.recipientSetup.add(OTHER_COLD);
    await toBook(OTHER_COLD, "Other");
    app.store.updateSettings({ globalMaxTradeUsd: 0.5 });
    const refused = await call<Execution>("POST", "/api/trade/execute", { ...manual(10), to: OTHER_COLD });
    const signed = vi.spyOn(app.chains.mock, "sign");
    const stopped = await app.executor.drive(refused.body.id);
    expect(stopped.status).toBe("skipped");
    expect(stopped.error).toMatch(/rent/i);
    expect(signed).not.toHaveBeenCalled();
  });

  it("a stop between the confirmation of the preparation and the new quote leaves a step that can be continued, not one that retries forever", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct() });
    app.chains.mock.recipientSetup.add(COLD);
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    expect((await app.executor.drive(e!.id, 1)).status).toBe("submitted"); // the preparation is on its way
    // The process dies after the confirmation is known but before the buy is queued for quoting again.
    const update = app.store.updateExecution.bind(app.store);
    const crash = vi.spyOn(app.store, "updateExecution").mockImplementation((id, patch) => {
      if (patch.status === "pending") throw new Error("killed");
      return update(id, patch);
    });
    await app.executor.drive(e!.id, 1);
    crash.mockRestore();
    // Whatever was half written is rolled back as a whole: the preparation is still the transaction in flight.
    const left = app.store.getExecution(e!.id)!;
    expect(left.status).toBe("submitted");
    expect(left.txs.some((t) => t.state === "signed" || t.state === "submitted")).toBe(true);
    const done = await app.executor.drive(e!.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(done.txs.map((t) => [t.label, t.state])).toEqual([
      ["create-account", "confirmed"],
      ["swap", "confirmed"],
    ]);
    expect(await balance(COLD, mBTC)).toBe(BigInt(done.actualOut!));
  });

  it("a stop between signing an approval and noting the swap that follows it doesn't lose the swap", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct() });
    const [e] = await deposit(w.id, mUSD, 1_000n * 10n ** 6n);
    const wrote: string[] = [];
    const db = app.store.db;
    const run = db.prepare.bind(db);
    // Fail the write of the remaining transactions, which used to be a second statement after the one that stores the signed approval.
    vi.spyOn(db, "prepare").mockImplementation(((sql: string) => {
      const statement = run(sql);
      if (/UPDATE executions SET params = \?/.test(sql)) {
        wrote.push(sql);
        return {
          ...statement,
          run: () => {
            throw new Error("killed");
          },
        } as unknown as typeof statement;
      }
      return statement;
    }) as typeof db.prepare);
    await app.executor.drive(e!.id, 1);
    vi.restoreAllMocks();
    expect(wrote.length).toBeGreaterThan(0);
    const half = app.store.getExecution(e!.id)!;
    // Either nothing of the approval was stored, or the approval and the swap that follows it were stored together.
    const approval = half.txs.find((t) => t.label === "approve");
    if (approval) expect((half.params.remaining as unknown[] | undefined)?.length ?? 0).toBeGreaterThan(0);
  });

  it("gives up when preparation keeps being asked for", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await strategy(w.id, { destination: direct() });
    app.chains.mock.recipientSetup.add(COLD);
    app.chains.mock.setupNeverLands = true;
    const [e] = await deposit(w.id, NATIVE, 2n * E18);
    const done = await app.executor.drive(e!.id);
    expect(done.status).toBe("failed");
    expect(done.error).toMatch(/kept needing preparation steps/);
    expect(done.txs.filter((t) => t.label === "swap")).toHaveLength(0);
  });
});

describe("who may decide where the money goes", () => {
  it("an API key of any scope can't change a strategy's destination address or delivery policy, nor aim a manual buy elsewhere", async () => {
    const w = await setupWallet();
    await toBook(COLD);
    await toBook(OTHER_COLD, "Other");
    const s = await strategy(w.id, { destination: direct(COLD, "direct_or_defer") });
    const edit = (destination: unknown, name = s.name) => ({ ...app.store.getStrategy(s.id), name, destination });
    const del = await call<{ error: string }>("PUT", `/api/strategies/${s.id}`, edit(direct(COLD, "direct_or_forward")), {});
    expect(del.status).toBe(200); // the owner can
    await call("PUT", `/api/strategies/${s.id}`, edit(direct(COLD, "direct_or_defer")), {});

    for (const scope of ["admin", "control"] as const) {
      const key = addApiKey(scope, `acr_${scope}`);
      // policy, address, and hold ↔ forward: all refused, for the scopes that can write at all
      for (const destination of [direct(COLD, "direct_or_forward"), direct(OTHER_COLD, "direct_or_defer"), direct(COLD, "forward"), { mode: "hold" }]) {
        const res = await call<{ error: string }>("PUT", `/api/strategies/${s.id}`, edit(destination), key);
        expect(res.status, `${scope} ${JSON.stringify(destination)}`).toBe(403);
      }
      // smuggled into the enable/disable call of an active strategy: refused as a whole, nothing applied
      const patched = await call<{ error: string }>("PATCH", `/api/strategies/${s.id}`, { enabled: true, destination: direct(OTHER_COLD, "forward") }, key);
      expect(patched.status, scope).toBe(400);
      expect(app.store.getStrategy(s.id)!.destination).toEqual({ mode: "forward", address: COLD, delivery: "direct_or_defer" });
    }

    const admin = addApiKey("admin", "acr_admin_2");
    // other edits with the destination unchanged still work for an admin key
    expect((await call("PUT", `/api/strategies/${s.id}`, edit(direct(COLD, "direct_or_defer"), "Renamed"), admin)).status).toBe(200);
    // a new strategy may start on hold, but not with a destination
    const body = {
      name: "New",
      enabled: false,
      walletId: w.id,
      percentBps: 5000,
      allocation: { mode: "basket", basketId: await basket([{ token: mBTC, weightBps: 10_000 }], "B2") },
    };
    expect((await call("POST", "/api/strategies", { ...body, destination: direct() }, admin)).status).toBe(403);
    expect((await call("POST", "/api/strategies", body, admin)).status).toBe(200);
    expect((await call("POST", "/api/strategies", { ...body, destination: direct() }, {})).status).toBe(200); // the owner

    // manual buys: with a recipient only the owner; without, the key keeps its right
    const manual = { walletId: w.id, assetIn: NATIVE, assetOut: mBTC, amountIn: (E18 / 10n).toString(), confirm: true };
    const before = app.store.listExecutions({ limit: 100, offset: 0 }).total;
    expect((await call("POST", "/api/trade/execute", { ...manual, to: COLD }, admin)).status).toBe(403);
    expect(app.store.listExecutions({ limit: 100, offset: 0 }).total).toBe(before);
    expect((await call("POST", "/api/trade/execute", manual, admin)).status).toBe(200);
    expect((await call("POST", "/api/trade/execute", { ...manual, to: COLD }, {})).status).toBe(200);
  });

  it("an API key can't move a strategy that forwards to another wallet, whatever the scope: the destination would be paid from there", async () => {
    const w = await setupWallet();
    const other = await setupWallet("Another spending wallet");
    await toBook(COLD);
    const s = await strategy(w.id, { destination: direct(), enabled: false });
    const hold = await strategy(w.id, { name: "Plain" });
    const move = (id: string, walletId: string) => ({ ...app.store.getStrategy(id), walletId });
    for (const scope of ["admin", "control"] as const) {
      const key = addApiKey(scope, `acr_move_${scope}`);
      const res = await call<{ error: string }>("PUT", `/api/strategies/${s.id}`, move(s.id, other.id), key);
      expect(res.status, scope).toBe(403);
      if (scope === "admin") expect(res.body.error).toBe("owner_required"); // a control key can't edit strategies at all
      expect(app.store.getStrategy(s.id)!.walletId, scope).toBe(w.id);
    }
    // a strategy that keeps what it buys still moves for an admin key; the owner can move any
    const admin = addApiKey("admin", "acr_move_admin_2");
    expect((await call("PUT", `/api/strategies/${hold.id}`, move(hold.id, other.id), admin)).status).toBe(200);
    expect((await call("PUT", `/api/strategies/${s.id}`, move(s.id, other.id), {})).status).toBe(200);
    expect(app.store.getStrategy(s.id)!.walletId).toBe(other.id);
  });

  it("a manual buy can only be paid to an address in the book", async () => {
    const w = await setupWallet();
    const res = await call<{ error: string }>("POST", "/api/trade/execute", {
      walletId: w.id,
      assetIn: NATIVE,
      assetOut: mBTC,
      amountIn: "1000",
      confirm: true,
      to: COLD,
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("not_in_address_book");
    expect(
      (await call("POST", "/api/trade/execute", { walletId: w.id, assetIn: NATIVE, assetOut: mBTC, amountIn: "1000", confirm: true, to: "nope" }, {})).status,
    ).toBe(400);
  });

  it("the preview names the recipient, the plan and what an extra transfer would add", async () => {
    const w = await setupWallet();
    await toBook(COLD, "Ledger");
    // a weekly schedule: the deposit waits in the pot, which is what a preview is made from
    const s = await strategy(w.id, { destination: direct(), schedule: { mode: "interval", every: "week", atUtc: "12:00", weekday: 1 } });
    await deposit(w.id, NATIVE, 2n * E18);
    const preview = await call<{
      delivery: { source: string; recipient: string; recipientLabel: string; policy: string; plan: string; transactions: number; forwardFeeUsd: number | null };
    }>("POST", `/api/strategies/${s.id}/preview`);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.delivery).toMatchObject({
      source: w.address,
      recipient: COLD,
      recipientLabel: "Ledger",
      policy: "direct_or_defer",
      plan: "direct",
      transactions: 1,
    });
    expect(preview.body.delivery.forwardFeeUsd).toBeGreaterThan(0);
    expect(preview.body.delivery).toMatchObject({ setupTransactions: 0 }); // the simulator's recipient needs no account
  });

  it("the preview says a direct buy on Solana may need one more transaction per token to open the recipient's token account", () => {
    expect(accountSetupTransactions("solana", "direct", 3)).toBe(3);
    for (const [chain, mode] of [
      ["solana", "forward"],
      ["solana", "none"],
      ["ethereum", "direct"],
      ["mock", "direct"],
    ] as const)
      expect(accountSetupTransactions(chain, mode, 3), `${chain} ${mode}`).toBe(0);
  });
});
