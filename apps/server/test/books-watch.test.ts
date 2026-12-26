import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSE_CONFIRMATION, NATIVE, type Execution, type Strategy, type Wallet } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import type { SignedTx } from "../src/chains/types.ts";
import { loadConfig } from "../src/config.ts";
import type { ExecutionRow } from "../src/db/store.ts";
import { BooksWatch } from "../src/engine/books.ts";
import { convertResult } from "../src/engine/convert.ts";
import { neverLanded } from "../src/engine/landing.ts";
import { reconcileStrategy } from "../src/engine/reconcile.ts";
import { NORMAL_AGE_MS, stuckOperations } from "../src/engine/stuck.ts";
import { PASSWORD } from "./vault/helpers.ts";

// Operations that used to stay unsettled for ever (docs/ARCHITECTURE.md, "Books"): each case failed before engine/books.ts.

const E18 = 10n ** 18n;
const [mUSD, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
const usd = (n: number) => BigInt(Math.round(n * 1e6));
const MIN = 60_000;

let dir: string;
let app: App;
let server: FastifyInstance;
let w: Wallet;
let s: Strategy;
let clock: number;
let books: BooksWatch;

async function call<T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object });
  return { status: res.statusCode, body: res.json() as T };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-books-watch-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  await call("POST", "/api/vault/init", { password: PASSWORD });
  w = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" })).body;
  app.chains.mock.injectDeposit(w.address, NATIVE, 5n * E18);
  await app.monitor.tick("mock");
  const basket = (await call<{ id: string }>("POST", "/api/baskets", { name: "B", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] })).body;
  s = (
    await call<Strategy>("POST", "/api/strategies", {
      name: "Watch",
      enabled: true,
      walletId: w.id,
      percentBps: 10_000,
      triggerAssets: ["*"],
      allocation: { mode: "basket", basketId: basket.id },
    })
  ).body;
  clock = Date.now();
  books = new BooksWatch({
    store: app.store,
    chains: app.chains,
    executor: app.executor,
    bridge: app.bridge,
    bus: app.bus,
    vault: app.vault,
    now: () => clock,
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

const row = (id: string): ExecutionRow => app.store.getExecution(id)!;
const events = (type: string) => app.store.listEvents({ type, limit: 20 });

/** A deposit's buy whose swap was signed and is said to be sent, but which no node took. */
async function sentIntoNowhere(): Promise<ExecutionRow> {
  app.chains.mock.injectDeposit(w.address, mUSD, usd(100));
  await app.monitor.tick("mock");
  await app.scheduler.tick();
  const [e] = app.store.executionsByStatus(["pending"]);
  const mock = app.chains.mock;
  const real = mock.broadcast.bind(mock);
  vi.spyOn(mock, "broadcast").mockImplementation(async (signed) => {
    if (!isSwap(signed)) return real(signed);
    // Accepted by a node and dropped: the simulator no longer waits for it to be sent.
    (mock as unknown as { signedOnly: Set<string> }).signedOnly.delete(signed.hash);
    return undefined;
  });
  await app.executor.drive(e!.id, 2); // the approval lands, the swap goes nowhere
  expect(row(e!.id).txs.at(-1)).toMatchObject({ label: "swap", state: "submitted" });
  return row(e!.id);
}
const isSwap = (signed: SignedTx) => (JSON.parse(Buffer.from(signed.raw, "base64").toString()) as { type: string }).type === "swap";

/** As an engine from before 2026-12-21 left it: three "expired" answers were enough to give the swap up and plan it anew. */
async function givenUp(): Promise<ExecutionRow> {
  const e = await sentIntoNowhere();
  return app.store.updateExecution(e.id, {
    status: "pending",
    txs: e.txs.map((t) => (t.label === "swap" ? { ...t, state: "expired" as const, expiredChecks: 3, lastExpiredCheckAt: 1 } : t)),
    nextAttemptAt: 0,
  });
}
/** Runs the executor's next `n` steps on it, each when it is due. */
async function due(id: string, n = 1): Promise<void> {
  for (let i = 0; i < n; i++) {
    app.store.updateExecution(id, { txs: row(id).txs.map((t) => (t.lastExpiredCheckAt ? { ...t, lastExpiredCheckAt: 1 } : t)), nextAttemptAt: 0 });
    await app.executor.drive(id, 1);
  }
}
/** A node that knows nothing of the transactions of this kind and says they expired; it can't prove it. */
function prunedNode() {
  const mock = app.chains.mock;
  const real = mock.getTxStatus.bind(mock);
  const moves = (signed: SignedTx) => ["swap", "transfer"].includes((JSON.parse(Buffer.from(signed.raw, "base64").toString()) as { type: string }).type);
  const spies = [
    vi.spyOn(mock, "getTxStatus").mockImplementation(async (signed, watch) => (moves(signed) ? { state: "expired" } : real(signed, watch))),
    vi.spyOn(mock, "provesNeverLanded").mockResolvedValue(false),
  ];
  return () => spies.forEach((x) => x.mockRestore());
}
const sentAgo = (id: string, ms: number) => app.store.updateExecution(id, { txs: row(id).txs.map((t) => (t.sentAt ? { ...t, sentAt: Date.now() - ms } : t)) });
const cancel = async (id: string) => expect((await call<Execution>("POST", `/api/executions/${id}/cancel`)).body.status).toBe("cancelled");

describe("a buy cancelled while its swap was thought expired", () => {
  it("gets its money back once the chain proves the swap never landed, once", async () => {
    const e = await givenUp();
    await cancel(e.id);
    // Unknown is not failed: nothing came back with the cancel, and the row was never looked at again.
    expect(app.store.hasReturnedCredit(e.id)).toBe(false);
    clock += 11 * MIN;
    await Promise.all([books.tick(), books.tick()]);
    await books.tick();
    expect(app.store.returnedCredit(e.id)?.amount).toBe(usd(100).toString());
    expect(row(e.id)).toMatchObject({ status: "cancelled" });
    expect(reconcileStrategy(app.store, s.id)).toMatchObject({ balanced: true, uncertain: [] });
    expect(events("books.returned")).toHaveLength(1);
  });

  it("does the same for an archived strategy, whose money goes where the owner sent the pot when closing it", async () => {
    const e = await givenUp();
    await cancel(e.id);
    expect((await call("POST", `/api/strategies/${s.id}/close`, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION })).status).toBe(200);
    await app.scheduler.tick();
    expect(app.store.getStrategy(s.id)!.lifecycle).toBe("archived");
    clock += 11 * MIN;
    await books.tick();
    expect(app.store.returnedCredit(e.id)?.amount).toBe(usd(100).toString());
    expect(app.store.openCredits(s.id)).toEqual([]); // released, not left in a pot nothing spends
    const books1 = reconcileStrategy(app.store, s.id)!;
    expect(books1).toMatchObject({ balanced: true, uncertain: [] });
    expect(books1.assets.find((a) => a.asset === mUSD)).toMatchObject({ released: usd(100).toString(), inFlight: "0" });
  });

  it("keeps the money where it is without a proof, and tells the owner what they can do, once", async () => {
    const e = await givenUp();
    await cancel(e.id);
    vi.spyOn(app.chains.mock, "provesNeverLanded").mockResolvedValue(false);
    clock += 20 * MIN;
    const report = await books.tick();
    expect(app.store.hasReturnedCredit(e.id)).toBe(false);
    expect(report.stuck).toMatchObject([
      { id: e.id, reason: "outcome_unknown", action: "return_to_pot", strategyId: s.id, asset: mUSD, amount: usd(100).toString() },
    ]);
    clock += 5 * MIN;
    await books.tick();
    expect(events("operation.stuck")).toHaveLength(1);
  });

  it("settles the buy when the swap turns up on the chain after all, and never buys again", async () => {
    const e = await givenUp();
    await cancel(e.id);
    vi.mocked(app.chains.mock.broadcast).mockRestore();
    await app.chains.mock.broadcast(e.txs.at(-1)!.signed); // it had reached a block nobody had seen
    const sign = vi.spyOn(app.chains.mock, "sign");
    clock += 11 * MIN;
    await books.tick();
    expect(row(e.id).status).toBe("submitted");
    expect((await app.executor.drive(e.id)).status).toBe("confirmed");
    expect(sign).not.toHaveBeenCalled();
    expect(app.store.hasReturnedCredit(e.id)).toBe(false);
    expect(reconcileStrategy(app.store, s.id)!.assets.find((a) => a.asset === mUSD)).toMatchObject({ spent: usd(100).toString(), unexplained: "0" });
  });

  it("leaves a fresh one to the executor's own checks", async () => {
    const e = await givenUp();
    await cancel(e.id);
    clock += 5 * MIN;
    await books.tick();
    expect(app.store.hasReturnedCredit(e.id)).toBe(false);
  });
});

describe("a failed resend", () => {
  it("never gives money back while the transaction may still land, whatever the resend answers", async () => {
    const e = await sentIntoNowhere();
    const mock = app.chains.mock;
    vi.spyOn(mock, "getTxStatus").mockResolvedValue({ state: "pending" });
    vi.mocked(mock.broadcast).mockRejectedValue(new Error("Transaction simulation failed: Blockhash not found (-32002)"));
    app.store.updateExecution(e.id, { txs: e.txs.map((t) => ({ ...t, lastBroadcastAt: 1 })), nextAttemptAt: 0 });
    await app.executor.drive(e.id, 1);
    expect(row(e.id).status).toBe("submitted");
    clock += 3 * 60 * MIN;
    const report = await books.tick();
    expect(app.store.hasReturnedCredit(e.id)).toBe(false);
    expect(report.stuck).toMatchObject([{ id: e.id, reason: "unconfirmed", action: "check_rpc" }]);
  });

  it("the same when every status read is rate limited: it stays tracked, and the owner hears about it", async () => {
    const e = await sentIntoNowhere();
    vi.spyOn(app.chains.mock, "getTxStatus").mockRejectedValue(new Error("HTTP 429 Too Many Requests"));
    for (let i = 0; i < 20; i++) {
      app.store.updateExecution(e.id, { nextAttemptAt: 0 });
      await app.executor.drive(e.id, 1);
    }
    expect(row(e.id).status).toBe("submitted");
    clock += 31 * MIN;
    expect((await books.tick()).stuck).toMatchObject([{ id: e.id, reason: "unconfirmed", detail: expect.stringMatching(/429/) }]);
  });
});

describe("a buy for a wallet of ours that was deleted since (ADR 0029)", () => {
  it("ends when its swap turns up after all, sends nothing to the address whose key is gone, and says so", async () => {
    const to = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Savings" })).body;
    await call("POST", "/api/address-book", { chain: "mock", address: to.address, label: "Savings", password: PASSWORD });
    const { id, ...body } = s;
    expect((await call("PUT", `/api/strategies/${id}`, { ...body, destination: { mode: "forward", address: to.address } })).status).toBe(200);
    const e = await givenUp();
    expect(e).toMatchObject({ toAddress: to.address, delivery: "forward" });
    await cancel(e.id);
    await call("POST", `/api/strategies/${id}/close`, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION });
    await app.scheduler.tick();
    expect((await call("DELETE", `/api/wallets/${to.id}`, { transactionsChecked: true })).status).toBe(200);

    vi.mocked(app.chains.mock.broadcast).mockRestore();
    await app.chains.mock.broadcast(e.txs.at(-1)!.signed);
    clock += 11 * MIN;
    await books.tick();
    expect((await app.executor.drive(e.id)).status).toBe("confirmed");
    expect(app.store.listExecutions({ kind: "forward", limit: 10, offset: 0 }).total).toBe(0);
    expect(events("forward.recipient_removed")).toMatchObject([{ level: "warn", data: { executionId: e.id, to: to.address } }]);
    expect((await books.tick()).stuck).toMatchObject([{ id: e.id, reason: "not_delivered", action: "dismiss" }]);
    // A conversion reads it the same: over, not on its way for ever.
    app.store.db.prepare("UPDATE executions SET kind = 'manual_buy', params = json_set(params, '$.groupId', 'group') WHERE id = ?").run(e.id);
    expect(convertResult(app.store, "group")).toMatchObject({ inFlight: 0, failed: 1 });
  });
});

describe("a swap that turns up after a later attempt was prepared", () => {
  it("never signs what the later attempt still had to do", async () => {
    const e = await givenUp();
    vi.mocked(app.chains.mock.broadcast).mockRestore();
    await app.chains.mock.broadcast(e.txs.at(-1)!.signed);
    // The later attempt had found the wallet short of money: not this swap's.
    const params = { ...e.params, remaining: [{ label: "swap", payload: { type: "swap" } }], unbackedAmount: usd(99).toString() };
    app.store.db.prepare("UPDATE executions SET params = ?, amount_in = '1' WHERE id = ?").run(JSON.stringify(params), e.id);
    const sign = vi.spyOn(app.chains.mock, "sign");
    const done = await app.executor.drive(e.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(sign).not.toHaveBeenCalled();
    // What was spent is what the landed swap spent, not what the later attempt was cut to.
    expect(done.amountIn).toBe(usd(100).toString());
    expect(reconcileStrategy(app.store, s.id)!.assets.find((a) => a.asset === mUSD)).toMatchObject({ spent: usd(100).toString(), unexplained: "0" });
  });
});

describe("a swap signed by a version that did not store what it spends", () => {
  it("gives nothing back on a later attempt's smaller amount when it turns up after all", async () => {
    const e = await givenUp();
    vi.mocked(app.chains.mock.broadcast).mockRestore();
    await app.chains.mock.broadcast(e.txs.at(-1)!.signed);
    const txs = e.txs.map(({ amountIn: _, ...t }) => t);
    app.store.db.prepare("UPDATE executions SET txs = ?, amount_in = ? WHERE id = ?").run(JSON.stringify(txs), usd(40).toString(), e.id);
    expect((await app.executor.drive(e.id)).status).toBe("confirmed");
    expect(app.store.hasReturnedCredit(e.id)).toBe(false);
    expect(reconcileStrategy(app.store, s.id)!.assets.find((a) => a.asset === mUSD)).toMatchObject({ spent: usd(100).toString(), unexplained: "0" });
  });
});

describe("a transfer given up on as expired", () => {
  it("does not stay open: it ends, and is found again when it did land", async () => {
    const mock = app.chains.mock;
    const toAddress = `0x${"5".repeat(40)}`;
    expect((await call("POST", "/api/address-book", { chain: "mock", address: toAddress, label: "Cold", password: PASSWORD })).status).toBeLessThan(300);
    mock.injectDeposit(w.address, mUSD, usd(10));
    const e = app.store.insertExecution({
      kind: "withdraw",
      mode: "live",
      status: "pending",
      chain: "mock",
      walletId: w.id,
      depositId: null,
      strategyId: null,
      parentId: null,
      assetIn: mUSD,
      assetOut: null,
      amountIn: usd(10).toString(),
      toAddress,
    })!;
    await app.executor.drive(e.id, 1);
    expect(row(e.id).status, row(e.id).error ?? "").toBe("submitted");
    const expired = vi.spyOn(mock, "getTxStatus").mockResolvedValue({ state: "expired" });
    vi.spyOn(mock, "broadcast").mockRejectedValue(new Error("-32002"));
    app.store.updateExecution(e.id, { attempts: 5 });
    sentAgo(e.id, 60 * MIN);
    for (let i = 0; i < 3; i++) {
      app.store.updateExecution(e.id, {
        txs: row(e.id).txs.map((t) => ({ ...t, lastExpiredCheckAt: t.lastExpiredCheckAt ? 1 : undefined })),
        nextAttemptAt: 0,
      });
      await app.executor.drive(e.id, 1);
    }
    expect(row(e.id).status).toBe("failed");
    expired.mockRestore();
    clock += 11 * MIN;
    await books.tick();
    expect((await app.executor.drive(e.id)).status).toBe("confirmed");
  });
});

describe("a replacement is signed only with a proof", () => {
  const swaps = (id: string) => row(id).txs.filter((t) => t.label !== "approve");

  it("after days of downtime a pruned node says expired, but the swap landed: no second swap, the owner is told, the first one counts", async () => {
    const e = await sentIntoNowhere();
    vi.mocked(app.chains.mock.broadcast).mockRestore();
    await app.chains.mock.broadcast(e.txs.at(-1)!.signed);
    sentAgo(e.id, 3 * 24 * 60 * MIN);
    app.chains.mock.injectDeposit(w.address, mUSD, usd(100)); // other money of the wallet, which a second swap would spend
    const restore = prunedNode();
    await due(e.id, 12);
    expect(swaps(e.id)).toHaveLength(1);
    expect(row(e.id).status).toBe("failed");
    expect(app.store.hasReturnedCredit(e.id)).toBe(false);
    expect(stuckOperations(app.store, clock + 60 * MIN, { vaultUnlocked: true })).toMatchObject([
      { id: e.id, reason: "outcome_unknown", action: "return_to_pot" },
    ]);
    restore();
    clock += 11 * MIN;
    await books.tick();
    expect((await app.executor.drive(e.id)).status).toBe("confirmed");
    expect(swaps(e.id)).toHaveLength(1);
    expect(app.store.hasReturnedCredit(e.id)).toBe(false);
    expect(reconcileStrategy(app.store, s.id)).toMatchObject({ balanced: true, uncertain: [] });
  });

  it("waits with paced checks while there is no proof, and buys again as soon as there is one", async () => {
    const e = await sentIntoNowhere();
    const restore = prunedNode();
    const waits: number[] = [];
    for (let i = 0; i < 10; i++) {
      await due(e.id);
      waits.push(Math.round((row(e.id).nextAttemptAt - Date.now()) / 1000));
    }
    expect(row(e.id).status).toBe("submitted");
    expect(swaps(e.id)).toHaveLength(1);
    expect(waits).toEqual([15, 15, 15, 30, 60, 60, 60, 60, 60, 60]);
    restore();
    vi.mocked(app.chains.mock.broadcast).mockRestore();
    await due(e.id);
    expect(row(e.id)).toMatchObject({ status: "pending" });
    expect(swaps(e.id)).toMatchObject([{ state: "expired", neverLanded: true }]);
    expect((await app.executor.drive(e.id)).status).toBe("confirmed");
    expect(swaps(e.id).map((t) => t.state)).toEqual(["expired", "confirmed"]);
    expect(reconcileStrategy(app.store, s.id)).toMatchObject({ balanced: true, uncertain: [] });
  });

  it("one an older engine gave up on is followed again before anything is signed", async () => {
    const e = await givenUp();
    sentAgo(e.id, 60 * MIN);
    prunedNode();
    await due(e.id, 6);
    expect(swaps(e.id)).toHaveLength(1);
    expect(row(e.id).status).toBe("failed");
    expect(app.store.hasReturnedCredit(e.id)).toBe(false);
    // The operator's retry is no proof either.
    await call("POST", `/api/executions/${e.id}/retry`);
    await due(e.id, 6);
    expect(swaps(e.id)).toHaveLength(1);
  });

  it.each(["withdraw", "forward"] as const)("a %s follows the same rule", async (kind) => {
    const mock = app.chains.mock;
    mock.injectDeposit(w.address, mUSD, usd(100));
    const real = mock.broadcast.bind(mock);
    vi.spyOn(mock, "broadcast").mockImplementation(async (signed) => {
      await real(signed); // it lands, and no node of ours shows it
    });
    prunedNode();
    const to = "0x00000000000000000000000000000000000000aa";
    expect((await call("POST", "/api/address-book", { chain: "mock", address: to, label: "Cold", password: PASSWORD })).status).toBeLessThan(300);
    const e = app.store.insertExecution({
      kind,
      mode: "paper",
      status: "pending",
      chain: "mock",
      walletId: w.id,
      depositId: null,
      strategyId: null,
      parentId: null,
      assetIn: mUSD,
      assetOut: null,
      amountIn: usd(10).toString(),
      toAddress: to,
    })!;
    await app.executor.drive(e.id, 1);
    expect(row(e.id).txs).toHaveLength(1);
    await due(e.id, 8);
    expect(row(e.id)).toMatchObject({ status: "submitted" });
    sentAgo(e.id, 60 * MIN);
    await due(e.id, 3);
    expect(row(e.id)).toMatchObject({ status: "failed" });
    expect(row(e.id).txs).toHaveLength(1);
    expect(await mock.getBalance(to, mUSD)).toBe(usd(10));
  });

  it("a buy made smaller by the balance and by the market, whose first swap expired, returns the rest once", async () => {
    const e = await sentIntoNowhere();
    vi.mocked(app.chains.mock.broadcast).mockRestore();
    // The next try finds 40 on the wallet and keeps the slice of 25 an earlier refusal chose (ADR 0008).
    app.store.db
      .prepare("UPDATE executions SET params = ?, fee_native = '7' WHERE id = ?")
      .run(JSON.stringify({ ...row(e.id).params, smallerSlice: true, sliceUsd: 25 }), e.id);
    await due(e.id, 3);
    expect(row(e.id)).toMatchObject({ status: "pending" });
    const mock = app.chains.mock;
    const real = mock.getBalance.bind(mock);
    vi.spyOn(mock, "getBalance").mockImplementation(async (a, asset) => (asset === mUSD ? usd(40) : real(a, asset)));
    const done = await app.executor.drive(e.id);
    expect(done).toMatchObject({ status: "confirmed", amountIn: usd(25).toString() });
    expect(BigInt(done.feeNative!)).toBeGreaterThan(7n);
    expect(app.store.returnedCredit(e.id)?.amount).toBe(usd(75).toString());
    expect(reconcileStrategy(app.store, s.id)).toMatchObject({ balanced: true, uncertain: [] });
  });
});

describe("a low balance read", () => {
  it("makes the buy smaller and writes nothing off: the rest is the pot's again", async () => {
    app.chains.mock.injectDeposit(w.address, mUSD, usd(100));
    await app.monitor.tick("mock");
    await app.scheduler.tick();
    const [e] = app.store.executionsByStatus(["pending"]);
    const mock = app.chains.mock;
    const real = mock.getBalance.bind(mock);
    vi.spyOn(mock, "getBalance").mockImplementation(async (a, asset) => (asset === mUSD ? usd(40) : real(a, asset)));
    const done = await app.executor.drive(e!.id);
    expect(done).toMatchObject({ status: "confirmed", amountIn: usd(40).toString() });
    expect(app.store.returnedCredit(e!.id)?.amount).toBe(usd(60).toString());
    expect(reconcileStrategy(app.store, s.id)!.assets.find((a) => a.asset === mUSD)).toMatchObject({ unbacked: "0", available: usd(60).toString() });
    // The node read right after all: the wallet is short, and the check says so the second time it sees it.
    vi.mocked(mock.getBalance).mockImplementation(async (a, asset) => (asset === mUSD ? 0n : real(a, asset)));
    await books.tick();
    expect((await books.tick()).mismatches).toMatchObject([{ kind: "shortfall", amount: usd(60).toString() }]);
  });
});

describe("a buy of an archived strategy that landed after all", () => {
  it("sends what it did not spend where the pot went, not to a pot nothing spends", async () => {
    const e = await givenUp();
    await cancel(e.id);
    await call("POST", `/api/strategies/${s.id}/close`, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION });
    await app.scheduler.tick();
    expect(app.store.getStrategy(s.id)!.lifecycle).toBe("archived");
    // Its pot share was larger than what the swap spends.
    app.store.db.prepare("UPDATE executions SET params = ? WHERE id = ?").run(JSON.stringify({ ...row(e.id).params, potAmountIn: usd(130).toString() }), e.id);
    vi.mocked(app.chains.mock.broadcast).mockRestore();
    await app.chains.mock.broadcast(e.txs.at(-1)!.signed);
    clock += 11 * MIN;
    await books.tick();
    expect((await app.executor.drive(e.id)).status).toBe("confirmed");
    expect(app.store.returnedCredit(e.id)?.amount).toBe(usd(30).toString());
    expect(app.store.openCredits(s.id)).toEqual([]);
  });

  it("does the same with everything when it had reverted", async () => {
    const e = await givenUp();
    await cancel(e.id);
    await call("POST", `/api/strategies/${s.id}/close`, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION });
    await app.scheduler.tick();
    vi.spyOn(app.chains.mock, "getTxStatus").mockResolvedValue({ state: "failed", fee: 1n, error: "reverted", height: 1n });
    clock += 11 * MIN;
    await books.tick();
    expect((await app.executor.drive(e.id)).status).toBe("failed");
    expect(app.store.returnedCredit(e.id)?.amount).toBe(usd(100).toString());
    expect(app.store.openCredits(s.id)).toEqual([]);
  });
});

describe("an in-flight buy with nothing in flight", () => {
  it("ends and gives its money back instead of being asked about for ever", async () => {
    const e = await sentIntoNowhere();
    app.store.updateExecution(e.id, { txs: e.txs.filter((t) => t.label === "approve") });
    clock += 11 * MIN;
    await books.tick();
    expect(row(e.id).status).toBe("failed");
    expect(app.store.returnedCredit(e.id)?.amount).toBe(usd(100).toString());
  });
});

describe("neverLanded on EVM", () => {
  it("is proven only by another mined transaction of ours on the same nonce", async () => {
    const e = await givenUp();
    const wallet = app.store.getWallet(w.id)!;
    const tx = e.txs.at(-1)!.signed;
    let seen: unknown = { state: "confirmed", fee: 1n, height: 90n, amountOut: null };
    const asked: string[] = [];
    const evm = {
      kind: "evm",
      getSafeHeight: async () => 100n,
      getTxStatus: async (t: SignedTx) => {
        asked.push(t.hash);
        if (seen instanceof Error) throw seen;
        return seen;
      },
    } as never;
    expect(await neverLanded(app.store, evm, wallet, tx)).toBe(false);
    const other = { ...e.txs.at(-1)!, signed: { ...tx, hash: "0xother" } };
    app.store.updateExecution(e.id, { txs: [...e.txs, { ...other, state: "submitted" as const }] });
    expect(await neverLanded(app.store, evm, wallet, tx)).toBe(false);
    app.store.updateExecution(e.id, { txs: [...e.txs, { ...other, state: "confirmed" as const }] });
    expect(await neverLanded(app.store, evm, wallet, tx)).toBe(true);
    expect(asked).toEqual(["0xother"]);
    // Read again, not believed: a block that was reorganised away, one too fresh, a node that doesn't answer.
    for (const now of [{ state: "pending" }, { state: "expired" }, { state: "confirmed", fee: 1n, height: 101n, amountOut: null }, new Error("429")]) {
      seen = now;
      expect(await neverLanded(app.store, evm, wallet, tx)).toBe(false);
    }
    seen = { state: "failed", fee: 1n, error: "reverted", height: 90n };
    expect(await neverLanded(app.store, evm, wallet, tx)).toBe(true);
  });
});

describe("what waits", () => {
  it("for a locked vault is told after a quarter of an hour, in one message however many buys wait", async () => {
    for (let i = 0; i < 2; i++) {
      app.chains.mock.injectDeposit(w.address, mUSD, usd(50));
      await app.monitor.tick("mock");
      await app.scheduler.tick();
    }
    app.vault.lock();
    for (const e of app.store.executionsByStatus(["pending"])) await app.executor.drive(e.id, 1);
    const waiting = app.store.executionsByStatus(["pending"]).length;
    expect(waiting).toBe(2);
    clock += 14 * MIN;
    expect((await books.tick()).stuck).toEqual([]);
    clock += 2 * MIN;
    const { stuck } = await books.tick();
    expect(stuck).toHaveLength(waiting);
    expect(stuck[0]).toMatchObject({ reason: "vault_locked", action: "unlock_vault" });
    expect(events("operation.stuck")).toHaveLength(1);
  });

  it("money of a pot behind a locked vault is listed after a quarter of an hour, with nothing planned for it", async () => {
    const watch = new BooksWatch({
      store: app.store,
      chains: app.chains,
      executor: app.executor,
      bridge: app.bridge,
      bus: app.bus,
      vault: app.vault,
      cantSign: () => !app.vault.unlocked,
      now: () => clock,
    });
    app.vault.lock();
    for (let i = 0; i < 2; i++) {
      app.chains.mock.injectDeposit(w.address, mUSD, usd(50));
      await app.monitor.tick("mock");
      await app.scheduler.tick();
    }
    expect(app.store.executionsByStatus(["pending"])).toEqual([]);
    clock += 14 * MIN;
    expect((await watch.tick()).stuck).toEqual([]);
    clock += 2 * MIN;
    expect((await watch.tick()).stuck).toMatchObject([
      { kind: "pot", reason: "vault_locked", action: "unlock_vault", strategyId: s.id, asset: mUSD, amount: usd(100).toString() },
    ]);
    await watch.tick();
    expect(events("operation.stuck")).toHaveLength(1);
    // A strategy that is off buys nothing anyway, and with the vault open nothing waits for it.
    app.store.setStrategyEnabled(s.id, false);
    expect((await watch.tick()).stuck).toEqual([]);
    app.store.setStrategyEnabled(s.id, true);
    await app.vault.unlock(PASSWORD);
    expect((await watch.tick()).stuck).toEqual([]);
  });

  it("a failing deposit scan is listed after an hour", () => {
    const scan = { chain: "solana" as const, lastOkAt: clock - NORMAL_AGE_MS.scan - 1, error: "HTTP 429" };
    expect(stuckOperations(app.store, clock, { vaultUnlocked: true, scans: [scan] })).toMatchObject([
      { kind: "scan", chain: "solana", reason: "scan_failing" },
    ]);
    expect(stuckOperations(app.store, clock, { vaultUnlocked: true, scans: [{ ...scan, error: null }] })).toEqual([]);
  });
});

describe("the scheduled check", () => {
  it("tells once when the books stop agreeing and once when they agree again; the report is stored", async () => {
    expect(await books.tick()).toMatchObject({ agree: true, mismatches: [], stuck: [] });
    app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: "7", note: "x" });
    app.store.consumeCredits(
      app.store.openCredits(s.id).map((c) => c.id),
      "gone",
    );
    for (let i = 0; i < 3; i++) await books.tick();
    expect(events("books.mismatch")).toHaveLength(1);
    const report = (await call<{ agree: boolean; mismatches: unknown[] }>("GET", "/api/diagnostics/books")).body;
    expect(report).toMatchObject({ agree: false, mismatches: [{ kind: "unexplained", strategyId: s.id, amount: "7" }] });
    app.store.db.prepare("DELETE FROM credits WHERE batch_id = 'gone'").run();
    for (let i = 0; i < 2; i++) await books.tick();
    expect(events("books.agree")).toHaveLength(1);
  });

  it("believes a wallet short of its pots only when it sees it twice", async () => {
    app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: usd(3).toString(), note: "x" });
    expect(await books.tick()).toMatchObject({ agree: true });
    expect(await books.tick()).toMatchObject({ agree: false, mismatches: [{ kind: "shortfall", walletId: w.id, amount: usd(3).toString() }] });
    // A balance that can't be read changes nothing that is known.
    clock += 61 * MIN;
    vi.spyOn(app.chains.mock, "getBalance").mockRejectedValue(new Error("429"));
    expect(await books.tick()).toMatchObject({ agree: false });
    expect(events("books.mismatch")).toHaveLength(1);
  });

  it("a problem that comes and goes is told once, and again only hours later", async () => {
    await books.tick();
    const lose = () => {
      app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: "7", note: "x" });
      app.store.consumeCredits(
        app.store.openCredits(s.id).map((c) => c.id),
        "gone",
      );
    };
    for (let i = 0; i < 4; i++) {
      lose();
      clock += 5 * MIN;
      expect((await books.tick()).agree).toBe(false);
      app.store.db.prepare("DELETE FROM credits WHERE batch_id = 'gone'").run();
      clock += 5 * MIN;
      expect((await books.tick()).agree).toBe(true);
    }
    expect(events("books.mismatch")).toHaveLength(1);
    expect(events("books.agree")).toHaveLength(1);
    lose();
    clock += 7 * 60 * MIN;
    await books.tick();
    expect(events("books.mismatch")).toHaveLength(2);
  });
});
