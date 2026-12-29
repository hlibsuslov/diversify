import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NATIVE, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import type { PreparedTx } from "../src/chains/types.ts";
import { loadConfig } from "../src/config.ts";
import type { ExecutionRow, NewExecution } from "../src/db/store.ts";
import { BOOK_KEY } from "../src/engine/address-book.ts";

/**
 * Issue #26, "Failures in the same run": two buys of one wallet and the router allowance and nonces they share. On the
 * simulator chain, which here keeps ERC-20 style allowances (approve sets one per wallet and token, a swap spends it or reverts):
 *
 * - A wallet with a transaction a node may hold starts nothing else, also while that transaction waits for its next check
 *   (LIT: its swap refused once by the RPC, then FT signed next to it and spent its allowance). A transaction only signed and
 *   parked by the emergency stop never reached a node: it doesn't hold the wallet, so a withdrawal still goes out.
 * - An approval covers every open buy of the wallet from that token (at most its balance), and a buy uses an allowance only when it
 *   covers them all: a buy whose swap had to wait after its approval keeps its share, and nobody approves twice.
 * - The swap after its approval is simulated and estimated at the approval's block and signed above the approval's nonce (ENA).
 */

const E18 = 10n ** 18n;
const [mUSD, mBTC, mETH, mDOGE] = MOCK_TOKENS.map((t) => t.address) as [string, string, string, string];
const PASSWORD = "correct horse battery staple";
const COLD = "0x1111111111111111111111111111111111111111";
const OPEN = ["pending", "quoted", "simulated", "signed", "submitted"];
const usd = (n: number) => BigInt(n) * 10n ** 6n;

let app: App;
let server: FastifyInstance;
let dir = "";
let defaults: ReturnType<App["store"]["getSettings"]>;
let seq = 0;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-allowance-race-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  defaults = app.store.getSettings();
  const init = await server.inject({ method: "POST", url: "/api/vault/init", payload: { password: PASSWORD } });
  expect(init.statusCode).toBe(200);
  app.store.setKv(BOOK_KEY, [{ id: randomUUID(), chain: "mock", address: COLD, label: "Cold", createdAt: new Date().toISOString() }]);
});
afterEach(() => {
  vi.restoreAllMocks();
  app.store.updateSettings(defaults);
  app.chains.mock.failNextTxs = 0;
  // Nothing a test left open may be stepped by a later test's tick.
  app.store.db.prepare(`UPDATE executions SET status = 'cancelled' WHERE status IN (${OPEN.map(() => "?").join(",")})`).run(...OPEN);
});
afterAll(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

/** A wallet with gas money and mUSD, recorded by a scan before any strategy exists: nobody's pot. */
async function wallet(holds: Record<string, bigint> = { [NATIVE]: E18, [mUSD]: usd(100) }): Promise<Wallet> {
  const res = await server.inject({ method: "POST", url: "/api/wallets", payload: { mode: "generate", chain: "mock", label: `Wallet ${++seq}` } });
  expect(res.statusCode).toBe(200);
  const w = res.json() as Wallet;
  for (const [asset, amount] of Object.entries(holds)) app.chains.mock.injectDeposit(w.address, asset, amount);
  await app.monitor.tick("mock");
  return w;
}

/** A buy from mUSD as the trade routes queue it. */
function buy(w: Wallet, assetOut: string, amount: bigint, e: Partial<NewExecution> = {}): ExecutionRow {
  const row = app.store.insertExecution({
    kind: "manual_buy",
    mode: "paper",
    status: "pending",
    chain: "mock",
    walletId: w.id,
    depositId: null,
    strategyId: null,
    parentId: null,
    assetIn: mUSD,
    assetOut,
    amountIn: amount.toString(),
    toAddress: null,
    params: {},
    ...e,
  });
  expect(row).not.toBeNull();
  return row!;
}

const get = (e: { id: string }) => app.store.getExecution(e.id)!;
const terminal = (e: { id: string }) => !OPEN.includes(get(e).status);

/** Ticks the executor until every one of `es` is settled, each retry made due at once (no waiting out backoffs). */
async function settle(...es: { id: string }[]): Promise<void> {
  for (let i = 0; i < 40 && !es.every(terminal); i++) {
    for (const e of es) if (!terminal(e)) app.store.updateExecution(e.id, { nextAttemptAt: 0 });
    await app.executor.tick();
  }
  expect(es.map((e) => get(e).status)).toEqual(es.map(() => "confirmed"));
}

/**
 * The simulator with ERC-20 allowances, built like the EVM driver: a swap from a token goes alone when the allowance covers what
 * the engine asks for (`allowance`, default its own amount), else after an approval of that; a swap the allowance can't pay
 * reverts on chain. `refuseFirstSend` makes the RPC refuse the first send of the matching tx (the node took nothing), and
 * `failFirstSimulation` makes the first simulation of the matching swap an RPC failure (retried later).
 */
function withAllowances(
  hooks: { refuseFirstSend?: (tx: Record<string, string>) => boolean; failFirstSimulation?: (tx: Record<string, string>) => boolean } = {},
) {
  const mock = app.chains.mock;
  const held = new Map<string, bigint>();
  const key = (owner: string, token: string) => `${owner.toLowerCase()}:${token.toLowerCase()}`;
  const approvals: bigint[] = [];
  const reverted: string[] = [];
  const build = mock.buildSwap.bind(mock);
  const simulate = mock.simulate.bind(mock);
  const send = mock.broadcast.bind(mock);
  let refused = false;
  let failed = false;

  vi.spyOn(mock, "buildSwap").mockImplementation(async (quote, owner, recipient, opts) => {
    const { dependsOnPrevious: _after, ...swap } = (await build(quote, owner, recipient, opts)).find((t) => t.label === "swap")!;
    if (quote.assetIn === NATIVE) return [swap];
    const allowance = (opts as { allowance?: bigint } | undefined)?.allowance;
    const need = allowance !== undefined && allowance > quote.amountIn ? allowance : quote.amountIn;
    if ((held.get(key(owner, quote.assetIn)) ?? 0n) >= need) return [swap];
    const approve: PreparedTx = { label: "approve", payload: { type: "approve", from: owner, token: quote.assetIn, amount: need.toString() } };
    return [approve, { ...swap, dependsOnPrevious: true }];
  });
  vi.spyOn(mock, "simulate").mockImplementation(async (tx, owner) => {
    const p = tx.payload as Record<string, string>;
    if (p.type === "swap" && p.assetIn !== NATIVE) {
      if (!failed && hooks.failFirstSimulation?.(p)) {
        failed = true;
        throw new Error("fetch failed");
      }
      if ((held.get(key(owner, p.assetIn!)) ?? 0n) < BigInt(p.amountIn!)) return { ok: false, error: "STF", fee: null, amountOut: null };
    }
    return simulate(tx, owner);
  });
  const sent = new Set<string>();
  vi.spyOn(mock, "broadcast").mockImplementation(async (signed) => {
    if (!sent.has(signed.hash)) {
      const p = JSON.parse(Buffer.from(signed.raw, "base64").toString()) as Record<string, string>;
      if (!refused && hooks.refuseFirstSend?.(p)) {
        refused = true;
        throw new Error("Missing or invalid parameters.");
      }
      sent.add(signed.hash);
      if (p.type === "approve") {
        held.set(key(p.from!, p.token!), BigInt(p.amount!));
        approvals.push(BigInt(p.amount!));
      } else if (p.type === "swap" && p.assetIn !== NATIVE) {
        const have = held.get(key(p.from!, p.assetIn!)) ?? 0n;
        if (have < BigInt(p.amountIn!)) {
          mock.failNextTxs++; // the router can't pull the tokens: STF on chain, the fee is paid all the same
          reverted.push(p.assetOut!);
        } else held.set(key(p.from!, p.assetIn!), have - BigInt(p.amountIn!));
      }
    }
    return send(signed);
  });
  return { approvals, reverted };
}

// =====================================================================================================================

describe("a wallet with a transaction a node may hold starts nothing else", () => {
  it("LIT/FT: while LIT's swap waits to be sent again after the RPC refused it, FT neither signs nor touches the allowance", async () => {
    const w = await wallet();
    const chain = withAllowances({ refuseFirstSend: (tx) => tx.type === "swap" && tx.assetOut === mBTC });
    const lit = buy(w, mBTC, usd(30));
    const ft = buy(w, mETH, usd(25));

    for (let i = 0; i < 5 && get(lit).status !== "signed"; i++) await app.executor.tick();
    expect(get(lit)).toMatchObject({ status: "signed", error: expect.stringMatching(/Missing or invalid parameters/) });
    expect(get(lit).nextAttemptAt).toBeGreaterThan(Date.now()); // waiting for its retry: not due, and not among the due rows

    for (let i = 0; i < 3; i++) await app.executor.tick();
    expect(get(ft)).toMatchObject({ status: "pending", attempts: 0, txs: [] });

    await settle(lit, ft);
    expect(chain.reverted).toEqual([]);
    expect(get(lit).txs.map((t) => [t.label, t.state])).toEqual([
      ["approve", "confirmed"],
      ["swap", "confirmed"],
    ]);
    // FT began only once LIT's swap had landed, and found its own share of the one approval.
    expect(get(ft).txs.map((t) => t.label)).toEqual(["swap"]);
    expect(chain.approvals).toEqual([usd(55)]);
  });

  it("a swap signed but parked by the emergency stop was never sent: a withdrawal from the wallet still goes out", async () => {
    const w = await wallet();
    const mock = app.chains.mock;
    const sign = mock.sign.bind(mock);
    vi.spyOn(mock, "sign").mockImplementationOnce(async (tx, key, opts) => {
      const signed = await sign(tx, key, opts);
      app.store.updateSettings({ killSwitch: true }); // between the signature and the first send
      return signed;
    });
    const parked = buy(w, mBTC, usd(30));
    await app.executor.tick();
    expect(get(parked)).toMatchObject({ status: "signed", error: "Signed, not sent: emergency stop is on" });
    expect(get(parked).txs[0]?.sentAt).toBeUndefined();

    const withdraw = buy(w, mBTC, E18 / 100n, { kind: "withdraw", assetIn: NATIVE, assetOut: null, toAddress: COLD });
    for (let i = 0; i < 4 && !terminal(withdraw); i++) await app.executor.tick();
    expect(get(withdraw).status).toBe("confirmed");
    expect(get(parked).status).toBe("signed");
  });
});

describe("an approval covers every open buy of the wallet from that token", () => {
  it("the allowance asked for is this buy and the wallet's other open buys from the token that may run now", async () => {
    const w = await wallet({ [NATIVE]: E18, [mUSD]: usd(100), [mETH]: E18 });
    const other = await wallet();
    const build = vi.spyOn(app.chains.mock, "buildSwap");
    const first = buy(w, mBTC, usd(30));
    const second = buy(w, mETH, usd(25));
    buy(w, NATIVE, usd(5), { kind: "gas_topup" }); // a gas top-up spends the same allowance
    const later = new Date(Date.now() + 86_400_000);
    buy(w, mDOGE, usd(7), { notBefore: later.toISOString(), nextAttemptAt: later.getTime() }); // waits for the US session
    buy(w, mDOGE, usd(6), { params: { simulated: true } }); // test money: never signs
    buy(w, mBTC, E18 / 10n, { assetIn: mETH }); // another token
    buy(other, mBTC, usd(40)); // another wallet
    app.store.updateExecution(buy(w, mDOGE, usd(9)).id, { status: "cancelled" });

    expect((await app.executor.drive(first.id)).status).toBe("confirmed");
    expect(build.mock.calls[0]?.[3]).toEqual({ feeLevel: "standard", allowance: usd(30 + 25 + 5) });
    // The first buy has landed: it no longer counts.
    expect((await app.executor.drive(second.id)).status).toBe("confirmed");
    expect(build.mock.calls[1]?.[3]).toEqual({ feeLevel: "standard", allowance: usd(25 + 5) });
  });

  it("never more than the wallet holds of the token", async () => {
    const w = await wallet({ [NATIVE]: E18, [mUSD]: usd(50) });
    const build = vi.spyOn(app.chains.mock, "buildSwap");
    const first = buy(w, mBTC, usd(30));
    buy(w, mETH, usd(40));
    expect((await app.executor.drive(first.id)).status).toBe("confirmed");
    expect(build.mock.calls[0]?.[3]).toEqual({ feeLevel: "standard", allowance: usd(50) }); // 30 + 40 open, 50 held
  });

  it("a buy whose swap couldn't start after its approval keeps its share: the next buy spends only its own, nobody approves twice", async () => {
    const w = await wallet();
    const chain = withAllowances({ failFirstSimulation: (tx) => tx.assetOut === mBTC });
    const lit = buy(w, mBTC, usd(30));
    const ft = buy(w, mETH, usd(25));

    // LIT's approval lands, then the RPC fails while its swap is simulated: LIT goes back to waiting, nothing of it in flight.
    await app.executor.drive(lit.id, 2);
    expect(get(lit)).toMatchObject({ status: "pending", error: expect.stringMatching(/fetch failed/) });
    expect(get(lit).txs.map((t) => [t.label, t.state])).toEqual([["approve", "confirmed"]]);

    expect((await app.executor.drive(ft.id)).status).toBe("confirmed");
    expect(get(ft).txs.map((t) => t.label)).toEqual(["swap"]);
    expect((await app.executor.drive(lit.id)).status).toBe("confirmed");
    expect(get(lit).txs.map((t) => t.label)).toEqual(["approve", "swap"]);
    expect(chain.approvals).toEqual([usd(55)]);
    expect(chain.reverted).toEqual([]);
  });
});

describe("the swap after its approval reads the chain after it (ENA)", () => {
  it("simulated and estimated at the approval's block, signed above the approval's nonce", async () => {
    const w = await wallet();
    const mock = app.chains.mock;
    const simulate = vi.spyOn(mock, "simulate");
    const sign = vi.spyOn(mock, "sign");
    const done = await app.executor.drive(buy(w, mBTC, usd(30)).id);
    expect(done.status).toBe("confirmed");
    const approval = done.txs.find((t) => t.label === "approve")!;
    const landed = await mock.getTxStatus(approval.signed);
    if (landed.state !== "confirmed") throw new Error(`approval is ${landed.state}`);

    const args = (calls: unknown[][], label: string) => calls.find(([tx]) => (tx as PreparedTx).label === label)?.[2];
    expect(args(simulate.mock.calls, "approve")).toEqual({ feeLevel: "standard" });
    expect(args(simulate.mock.calls, "swap")).toEqual({ feeLevel: "standard", atBlock: landed.height });
    expect(args(sign.mock.calls, "approve")).toEqual({ feeLevel: "standard", beforeSign: expect.any(Function) });
    expect(args(sign.mock.calls, "swap")).toEqual({
      feeLevel: "standard",
      beforeSign: expect.any(Function),
      atBlock: landed.height,
      minNonce: approval.signed.validity.nonce! + 1,
    });
  });
});
