import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSE_CONFIRMATION, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { leasesOf } from "../src/db/lease-store.ts";
import { insertBridgeOp } from "../src/db/bridge-store.ts";
import type { WalletRow } from "../src/db/store.ts";
import { freeWallets } from "../src/engine/wallet-pool.ts";
import { ABANDON, PASSWORD } from "./vault/helpers.ts";

// ADR 0014: a strategy leases a wallet of the recovery phrase and an archived one gives it back. Nothing is deleted, a late deposit is
// never invested by whoever has the address next, and a deposit counts for a strategy only from the start of its lease.

const [mUSD, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
const usd = (n: number) => BigInt(n) * 10n ** 6n;
/** Weekly on a weekday hours away: the pot waits instead of being spent at once. */
const weekly = { schedule: { mode: "interval", every: "week", atUtc: "00:00", weekday: 3 } };

let dir: string;
let app: App;
let server: FastifyInstance;
let basketId: string;

async function call<T = Record<string, unknown>>(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object });
  return { status: res.statusCode, body: res.json() as T };
}
const create = (over: Record<string, unknown> = {}) =>
  call<Strategy & { error?: string }>("POST", "/api/strategies", {
    name: "S",
    enabled: true,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId },
    ...weekly,
    ...over,
  });
async function open(name: string, over: Record<string, unknown> = {}): Promise<Strategy> {
  const res = await create({ name, ...over });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}
async function close(s: Strategy): Promise<void> {
  const res = await call("POST", `/api/strategies/${s.id}/close`, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}
const scan = () => app.monitor.tick("mock");
async function arrives(w: Pick<WalletRow, "address">, amount: number): Promise<void> {
  app.chains.mock.injectDeposit(w.address, mUSD, usd(amount));
  await scan();
}
const wallet = (s: Strategy) => app.store.getWallet(s.walletId)!;
const pot = (s: Strategy) => app.store.openCredits(s.id).reduce((sum, c) => sum + BigInt(c.amount), 0n);
const warnings = () => app.store.listEvents({ type: "deposit.closed_wallet", limit: 20 });
const use = async (id: string) => (await call<Wallet[]>("GET", "/api/wallets")).body.find((w) => w.id === id)!.use!;

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date("2026-12-14T12:00:00Z")); // a Monday: the weekly spend is two days away
  dir = mkdtempSync(join(tmpdir(), "diversify-pool-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
  expect((await call("POST", "/api/vault/seed", { mode: "import", mnemonic: ABANDON })).status).toBe(200);
  basketId = (await call<{ id: string }>("POST", "/api/baskets", { name: "Mix", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] })).body.id;
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("which wallet a new strategy gets", () => {
  it("derives one when none is free, gives it back on closing, and the next strategy takes the lowest free index", async () => {
    const a = await open("A");
    const b = await open("B");
    expect([wallet(a).hdIndex, wallet(b).hdIndex]).toEqual([1, 2]);
    await close(b);
    await close(a);
    const c = await open("C");
    expect(c.walletId).toBe(a.walletId);
    expect(app.store.listWallets()).toHaveLength(2);
    expect(await use(c.walletId)).toMatchObject({ state: "leased", strategies: [{ id: c.id, name: "C" }], before: [{ id: a.id, name: "A" }] });
    expect(await use(b.walletId)).toMatchObject({ state: "free", strategies: [] });
    // The closed strategy still says where it ran.
    expect(app.store.getStrategy(a.id)?.walletId).toBe(a.walletId);
  });

  it("two creations at once never get the same wallet", async () => {
    await close(await open("Old"));
    const made = await Promise.all([create({ name: "X" }), create({ name: "Y" }), create({ name: "Z" })]);
    expect(made.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(new Set(made.map((r) => r.body.walletId)).size).toBe(3);
  });

  it("works with a locked vault while a wallet is free, and says to unlock it when none is", async () => {
    await close(await open("Old"));
    expect((await call("POST", "/api/vault/lock")).status).toBe(200);
    expect((await create({ name: "One" })).status).toBe(200);
    const none = await create({ name: "Two" });
    expect(none).toMatchObject({ status: 423, body: { error: "vault_locked" } });
    expect(app.store.listStrategies().map((s) => s.name)).toEqual(["Old", "One"]);
  });

  it("a creation that fails half way leaves neither the strategy, nor the lease, nor the wallet", async () => {
    vi.spyOn(app.store, "getStrategy").mockImplementationOnce(() => {
      throw new Error("crash");
    });
    expect((await create()).status).toBe(500);
    expect(app.store.listStrategies()).toEqual([]);
    expect(app.store.listWallets()).toEqual([]);
    expect(wallet(await open("After")).hdIndex).toBe(1);
  });

  it("never hands out a disabled, imported or primary wallet, or one an open strategy sends to", async () => {
    const [a, b, c] = [await open("A"), await open("B"), await open("C")];
    for (const s of [a, b, c]) await close(s);
    expect((await call("PATCH", `/api/wallets/${a.walletId}`, { enabled: false })).status).toBe(200);
    expect((await call("PUT", "/api/primary-wallets/mock", { walletId: b.walletId })).status).toBe(200);
    await call("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Generated" });
    expect(freeWallets(app.store, "mock").map((w) => w.id)).toEqual([c.walletId]);
    expect((await use(a.walletId)).state).toBe("outside");
    expect((await use(b.walletId)).state).toBe("outside");
  });

  it("an index is never handed out again after its wallet is removed", async () => {
    const a = await open("A", { enabled: false });
    expect((await call("DELETE", `/api/strategies/${a.id}`)).status).toBe(200);
    expect((await call("DELETE", `/api/wallets/${a.walletId}`)).status).toBe(200);
    expect(wallet(await open("B")).hdIndex).toBe(2);
  });
});

describe("when a wallet is free", () => {
  it("not while its strategy is closing or anything on it is open", async () => {
    const a = await open("A");
    app.store.setStrategyLifecycle(a.id, "closing", { pot: { action: "release" } });
    expect(freeWallets(app.store, "mock")).toEqual([]);
    app.store.setStrategyLifecycle(a.id, "archived");
    expect(freeWallets(app.store, "mock").map((w) => w.id)).toEqual([a.walletId]);

    const deposit = app.store.insertDeposit({
      chain: "mock",
      walletId: a.walletId,
      txHash: "0x01",
      logIndex: 0,
      asset: mUSD,
      amount: "1",
      fromAddress: null,
      blockNumber: "1",
      blockTime: null,
      status: "pending",
      note: null,
      usdValue: null,
      simulated: false,
    })!;
    expect(freeWallets(app.store, "mock")).toEqual([]);
    expect((await use(a.walletId)).state).toBe("settling");
    app.store.db.prepare("UPDATE deposits SET status = 'confirmed' WHERE id = ?").run(deposit.id);
    expect(freeWallets(app.store, "mock")).toHaveLength(1);

    app.store.addCredit({ strategyId: a.id, walletId: a.walletId, depositId: deposit.id, asset: mUSD, amount: "1", simulated: false });
    expect(freeWallets(app.store, "mock")).toEqual([]);
  });

  it("not while a trade, a transfer or a move between chains on it has not ended", async () => {
    const a = await open("A");
    await close(a);
    const free = () => freeWallets(app.store, "mock").length === 1;
    expect(free()).toBe(true);

    const e = app.store.insertExecution({
      kind: "withdraw",
      mode: "live",
      status: "pending",
      chain: "mock",
      walletId: a.walletId,
      assetIn: mUSD,
      amountIn: "1",
      params: {},
    } as never)!;
    const execution = (status: string) => app.store.db.prepare("UPDATE executions SET status = ? WHERE id = ?").run(status, e.id);
    for (const status of ["pending", "quoted", "simulated", "signed", "submitted", "held"]) {
      execution(status);
      expect(free(), status).toBe(false);
    }
    execution("confirmed");
    expect(free()).toBe(true);
    // Sent and given up as expired: only a proof that it never landed ends it, also for money no strategy had.
    const ended = (proof: object) =>
      app.store.db
        .prepare("UPDATE executions SET status = 'failed', txs = ? WHERE id = ?")
        .run(JSON.stringify([{ label: "transfer", state: "expired", signed: { hash: "0x02" }, ...proof }]), e.id);
    ended({});
    expect(free(), "sent, end unknown").toBe(false);
    ended({ neverLanded: true });
    expect(free(), "proven not sent").toBe(true);
    execution("confirmed");

    const op = insertBridgeOp(app.store, {
      kind: "lane",
      strategyId: a.id,
      adapter: "relay",
      sourceChain: "mock",
      destChain: "bsc",
      sourceWalletId: "elsewhere",
      destWalletId: a.walletId,
      recipient: "0x03",
      sourceAsset: mUSD,
      destAsset: mUSD,
      amount: "1",
      plan: {},
      createdBy: "policy",
    } as never);
    const move = (state: string, kind: string) => app.store.db.prepare("UPDATE bridge_ops SET state = ?, kind = ? WHERE id = ?").run(state, kind, op.id);
    for (const state of ["PLANNED", "APPROVED", "SOURCE_SUBMITTED", "BRIDGE_PENDING", "DESTINATION_RECEIVED", "RECOVERY_REQUIRED"]) {
      move(state, "lane");
      expect(free(), state).toBe(false);
    }
    // Only proposed by hand: it holds nothing, and may never be approved.
    move("PLANNED", "manual");
    expect(free()).toBe(true);
    for (const state of ["SETTLED", "DELIVERED", "FAILED"]) {
      move(state, "lane");
      expect(free(), state).toBe(true);
    }
  });
});

describe("whose deposit it is", () => {
  it("one that arrives while the wallet is free is recorded, told once and never invested by the next strategy", async () => {
    const a = await open("A");
    await scan();
    await close(a);
    await arrives(wallet(a), 7);
    await scan();
    expect(app.store.listDeposits({ limit: 10, offset: 0 }).items).toHaveLength(1);
    expect(warnings()).toHaveLength(1);

    const b = await open("B");
    expect(b.walletId).toBe(a.walletId);
    await scan();
    expect(pot(b)).toBe(0n);
    // Turning it off and on looks for missed deposits: that one still isn't its.
    await call("PATCH", `/api/strategies/${b.id}`, { enabled: false });
    await call("PATCH", `/api/strategies/${b.id}`, { enabled: true });
    expect(pot(b)).toBe(0n);

    await arrives(wallet(b), 5);
    expect(pot(b)).toBe(usd(5));
    expect(warnings()).toHaveLength(1);
  });

  it("one sent before the lease but seen after it is not the new strategy's, and the owner is told", async () => {
    const a = await open("A");
    await scan();
    await close(a);
    app.chains.mock.injectDeposit(wallet(a).address, mUSD, usd(9));
    const b = await open("B");
    expect(b.walletId).toBe(a.walletId);
    await scan();
    expect(pot(b)).toBe(0n);
    expect(warnings().map((e) => e.message)).toEqual([expect.stringContaining("before 'B' got its address")]);
  });

  it("goes by block times when the chain can't be asked for its head", async () => {
    const a = await open("A");
    await scan();
    await close(a);
    vi.spyOn(app.chains.mock, "getHead").mockRejectedValueOnce(new Error("rpc down"));
    const b = await open("B");
    expect(leasesOf(app.store.db, b.walletId).at(-1)).toMatchObject({ strategyId: b.id, leasedHeight: null });
    vi.setSystemTime(Date.now() + 60_000);
    await arrives(wallet(b), 5);
    expect(pot(b)).toBe(usd(5));
  });

  it("a paused strategy's deposit is still its own, and is picked up when it is turned on", async () => {
    await close(await open("A"));
    const b = await open("B", { enabled: false });
    await scan();
    await arrives(wallet(b), 4);
    expect(warnings()).toEqual([]);
    await call("PATCH", `/api/strategies/${b.id}`, { enabled: true });
    expect(pot(b)).toBe(usd(4));
  });
});

describe("sharing a wallet", () => {
  it("an older client that names a wallet in use shares it; shareWallet: false refuses", async () => {
    const a = await open("A", { percentBps: 5_000 });
    expect(await create({ name: "No", walletId: a.walletId, shareWallet: false })).toMatchObject({ status: 409, body: { error: "wallet_in_use" } });
    const b = await open("B", { percentBps: 5_000, walletId: a.walletId });
    expect((await use(a.walletId)).state).toBe("shared");
    await scan();
    await arrives(wallet(a), 10);
    expect([pot(a), pot(b)]).toEqual([usd(5), usd(5)]);
    // One of them closing doesn't free it.
    await close(a);
    expect(freeWallets(app.store, "mock")).toEqual([]);
    expect(wallet(await open("C")).hdIndex).toBe(2);
    await close(b);
    expect(freeWallets(app.store, "mock").map((w) => w.id)).toEqual([a.walletId]);
  });

  it("a strategy moved to another wallet gives its own back", async () => {
    const a = await open("A", { enabled: false });
    const spare = await call<Wallet>("POST", "/api/wallets", { mode: "derive", chain: "mock", label: "Spare", role: "deposit" });
    const {
      id: _i,
      lifecycle: _l,
      closedAt: _c,
      state: _s,
      chain: _ch,
      createdAt: _ca,
      updatedAt: _u,
      rebalance: _r,
      lanes: _la,
      ...input
    } = a as Strategy & { lanes?: unknown };
    const moved = await call("PUT", `/api/strategies/${a.id}`, { ...input, walletId: spare.body.id });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(freeWallets(app.store, "mock").map((w) => w.id)).toEqual([a.walletId]);
  });
});

it("random openings, closings and deposits: one strategy per wallet, every deposit its own strategy's, no index lost", async () => {
  let seed = 20261222;
  // mulberry32: the same sequence on every run.
  const rnd = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * n);
  };
  const live: Strategy[] = [];
  /** What each strategy should have been credited, from the test's own account of who had the address when the money was sent. */
  const owed = new Map<string, bigint>();
  const indexes = new Set<number>();
  let unowned = 0;
  const wallets = () => app.store.listWallets();
  for (let step = 0; step < 150; step++) {
    const roll = rnd(10);
    if (roll < 3) {
      const made = await Promise.all(Array.from({ length: 1 + rnd(2) }, (_, i) => open(`S${step}.${i}`)));
      for (const s of made) {
        live.push(s);
        owed.set(s.id, 0n);
      }
    } else if (roll < 6 && live.length > 0) {
      await close(live.splice(rnd(live.length), 1)[0]!);
    } else if (wallets().length > 0) {
      const w = wallets()[rnd(wallets().length)]!;
      const cents = 1 + rnd(1_000);
      // A first scan starts at the head: money sent before it is never seen, here as in life.
      await scan();
      app.chains.mock.injectDeposit(w.address, mUSD, BigInt(cents) * 10_000n);
      const owner = live.find((s) => s.walletId === w.id);
      if (owner) owed.set(owner.id, owed.get(owner.id)! + BigInt(cents) * 10_000n);
      else unowned++;
      // Sometimes the address changes hands before the monitor sees the money.
      if (!owner && rnd(2) === 0) {
        const s = await open(`L${step}`);
        live.push(s);
        owed.set(s.id, 0n);
      }
      await scan();
    }
    const open_ = app.store.db.prepare("SELECT wallet_id, COUNT(*) n FROM wallet_leases WHERE released_at IS NULL GROUP BY wallet_id").all() as { n: number }[];
    expect(open_.every((r) => r.n === 1)).toBe(true);
    expect(open_).toHaveLength(live.length);
    for (const w of wallets()) indexes.add(w.hdIndex!);
  }
  for (const [id, amount] of owed) {
    const got = app.store.db
      .prepare("SELECT COALESCE(SUM(CAST(amount AS INTEGER)), 0) n FROM credits WHERE strategy_id = ? AND deposit_id IS NOT NULL")
      .get(id) as { n: number };
    expect(BigInt(got.n), app.store.getStrategy(id)?.name).toBe(amount);
  }
  expect(unowned).toBeGreaterThan(5);
  // Every index from 1 up, each with one wallet: a walk of the phrase finds them all.
  expect(
    wallets()
      .map((w) => w.hdIndex)
      .sort((a, b) => a! - b!),
  ).toEqual(Array.from({ length: indexes.size }, (_, i) => i + 1));
  expect(indexes.size).toBeLessThan(owed.size);
}, 60_000);
