import "./cheap-kdf.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLOSE_CONFIRMATION,
  NATIVE,
  REPAIR_CONFIRMATION,
  type Execution,
  type RepairResult,
  type SendGroup,
  type SendGroupEstimate,
  type Strategy,
  type Wallet,
  type WithdrawEstimate,
} from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { fundingSources } from "../src/api/funding.ts";
import { walletResiduals } from "../src/engine/residuals.ts";
import { BOOK_KEY } from "../src/engine/address-book.ts";
import { insertBridgeOp } from "../src/db/bridge-store.ts";
import { archiveStrategy } from "../src/engine/lifecycle.ts";
import { reconcileStrategy } from "../src/engine/reconcile.ts";
import { settleUnspent } from "../src/engine/settlement.ts";
import { coinClaimedByOthers, walletClaims } from "../src/engine/wallet-claims.ts";

// ADR 0006: a withdrawal takes only a wallet's free balance; money credited to strategies or owed to lanes needs the owner's
// session, the master password and an explicit confirmation, and goes back to the strategies if nothing was sent.

const E18 = 10n ** 18n;
const [mUSD, mBTC, mETH] = MOCK_TOKENS.map((t) => t.address) as [string, string, string];
const PASSWORD = "correct horse battery staple";
const COLD = "0x1111111111111111111111111111111111111111";
const USD = (n: number) => BigInt(Math.round(n * 1_000_000));
type Err = { error: string; message: string };

let dir: string;
let app: App;
let server: FastifyInstance;

async function call<T = unknown>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await server.inject({ method: method as "POST", url, payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}

let w: Wallet;
let s: Strategy;
let requestId: string;

/** A wallet holding 10 mUSD, 6 of it credited to a strategy: 3 to buy with here, 3 owed to its BSC lane. Free: 4. */
async function setup(): Promise<void> {
  expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
  w = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" })).body;
  app.chains.mock.injectDeposit(w.address, NATIVE, E18);
  const basket = await call<{ id: string }>("POST", "/api/baskets", { name: "Basket", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] });
  s = (
    await call<Strategy>("POST", "/api/strategies", {
      name: "Stack",
      enabled: false,
      walletId: w.id,
      percentBps: 10_000,
      triggerAssets: [mUSD],
      allocation: { mode: "basket", basketId: basket.body.id },
    })
  ).body;
  expect(s.id).toBeTruthy();
  // The balance lands without a deposit scan: the credits below are the whole of the books.
  app.chains.mock.injectDeposit(w.address, mUSD, USD(10));
  app.store.addCredit({ id: "c-here", strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: USD(3).toString() });
  app.store.db.prepare("UPDATE credits SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = 'c-here'").run();
  app.store.addCredit({ id: "c-lane", strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: USD(3).toString(), reservedForLane: "bsc" });
  await call("POST", "/api/address-book", { chain: "mock", address: COLD, label: "Cold", password: PASSWORD });
}

const sumOf = (asset: string) =>
  app.store
    .openCredits(s.id)
    .filter((c) => c.asset === asset)
    .reduce((n, c) => n + BigInt(c.amount), 0n);
const openSum = () => sumOf(mUSD);
/** What the mock chain charges for any transaction, and so what it keeps for a transfer's fee. */
const FEE = 21_000n * 3_000_000_000n;
const executions = () => app.store.listExecutions({ limit: 50, offset: 0 }).total;
const body = (amount: bigint, extra: Record<string, unknown> = {}) => ({
  walletId: w.id,
  asset: mUSD,
  amount: amount.toString(),
  to: COLD,
  confirm: true,
  ...extra,
});
const live = () => app.store.updateSettings({ tradingMode: "live" });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-withdraw-guard-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  app.store.db.exec("PRAGMA synchronous = OFF"); // nothing here outlives the run
  server = await buildServer(app);
  vi.spyOn(app.executor, "tick").mockResolvedValue(undefined);
  await setup();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("POST /api/withdraw takes only the free balance", () => {
  it("over the free amount (credits owed to a lane count as committed): 409 with the free amount, nothing queued", async () => {
    const res = await call<Err>("POST", "/api/withdraw", body(USD(5)));
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("committed_funds");
    expect(res.body.message).toContain("4");
    expect(executions()).toBe(0);
    expect(openSum()).toBe(USD(6));
  });

  it("at or below the free amount: queued as before, no credit touched", async () => {
    expect((await call<Execution>("POST", "/api/withdraw", body(USD(1)))).status).toBe(200);
    // The first one is in flight now: 3 of the 4 are still free.
    expect((await call<Err>("POST", "/api/withdraw", body(USD(3) + 1n))).body.error).toBe("committed_funds");
    expect((await call<Execution>("POST", "/api/withdraw", body(USD(3)))).status).toBe(200);
    expect(openSum()).toBe(USD(6));
  });

  it("more than the wallet holds outside open operations: refused even with the password", async () => {
    live();
    const res = await call<Err>("POST", "/api/withdraw", body(USD(11), { spendCommitted: { password: PASSWORD } }));
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("not_available");
    expect(openSum()).toBe(USD(6));
  });

  it("taking committed money: a wrong password is 403, an API key of any scope is 403, paper mode is 409", async () => {
    live();
    const wrong = await call<Err>("POST", "/api/withdraw", body(USD(5), { spendCommitted: { password: "nope" } }));
    expect(wrong.status).toBe(403);
    expect(wrong.body.error).toBe("bad_password");
    const key = await call<{ secret: string }>("POST", "/api/api-keys", { name: "agent", scope: "admin" });
    const byKey = await call<Err>("POST", "/api/withdraw", body(USD(5), { spendCommitted: { password: PASSWORD } }), {
      authorization: `Bearer ${key.body.secret}`,
    });
    expect(byKey.status).toBe(403);
    app.store.updateSettings({ tradingMode: "paper" });
    const paper = await call<Err>("POST", "/api/withdraw", body(USD(5), { spendCommitted: { password: PASSWORD } }));
    expect(paper.status).toBe(409);
    expect(paper.body.error).toBe("paper_mode");
    expect(executions()).toBe(0);
    expect(openSum()).toBe(USD(6));
  });

  it("the owner with the master password: queued, audited, and the extra amount consumed in the same write (once per key)", async () => {
    live();
    const req = body(USD(5), { spendCommitted: { password: PASSWORD }, idempotencyKey: "send-1:musd" });
    const res = await call<Execution>("POST", "/api/withdraw", req);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // 4 free + 1 committed: the oldest credit (3) is taken, 2 of it comes back as change.
    expect(openSum()).toBe(USD(5));
    expect(app.store.openCredits(s.id).map((c) => c.id)).not.toContain("c-here");
    const audit = app.store.listEvents({ type: "withdraw.committed", limit: 5 });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.data).toMatchObject({ executionId: res.body.id, committed: USD(1).toString() });
    // The same request again: the same withdrawal, nothing consumed twice.
    const again = await call<Execution>("POST", "/api/withdraw", req);
    expect(again.body.id).toBe(res.body.id);
    expect(openSum()).toBe(USD(5));
    expect(executions()).toBe(1);
  });

  it("nothing sent (cancelled): the credits are back exactly as they were, change included", async () => {
    live();
    const res = await call<Execution>("POST", "/api/withdraw", body(USD(5), { spendCommitted: { password: PASSWORD } }));
    expect((await call("POST", `/api/executions/${res.body.id}/cancel`)).status).toBe(200);
    expect(openSum()).toBe(USD(6));
    expect(
      app.store
        .openCredits(s.id)
        .map((c) => c.id)
        .sort(),
    ).toEqual(["c-here", "c-lane"]);
    // A cancel is final; a failed one that took committed money is never retried: a new withdrawal asks again.
    expect((await call<Err>("POST", `/api/executions/${res.body.id}/retry`)).status).toBe(409);
  });

  it("nothing sent after its change was spent: what it took is credited back, the change is not counted twice", async () => {
    live();
    const res = await call<Execution>("POST", "/api/withdraw", body(USD(5), { spendCommitted: { password: PASSWORD } }));
    const change = app.store.openCredits(s.id).find((c) => c.id !== "c-lane")!;
    expect(app.store.consumeCredits([change.id], "batch-later")).toBe(1);
    app.chains.mock.injectDeposit(w.address, mUSD, 0n);
    // The executor refuses it before signing: the wallet no longer holds the amount.
    vi.spyOn(app.chains.mock, "getBalance").mockResolvedValue(USD(1));
    const done = await app.executor.drive(res.body.id);
    expect(done.status).toBe("failed");
    expect(done.txs).toHaveLength(0);
    // 3 owed to the lane + the 1 the withdrawal took back (the 2 of change went into a batch).
    expect(openSum()).toBe(USD(4));
  });

  it("sent: the credits stay taken and the books still balance (withdrawn)", async () => {
    live();
    const res = await call<Execution>("POST", "/api/withdraw", body(USD(5), { spendCommitted: { password: PASSWORD } }));
    const done = await app.executor.drive(res.body.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(openSum()).toBe(USD(5));
    const ledger = reconcileStrategy(app.store, s.id)!.assets.find((a) => a.asset === mUSD)!;
    expect(ledger).toMatchObject({ withdrawn: USD(1).toString(), unexplained: "0" });
  });

  it("the chain's coin: never sent as 'the balance minus the fee' when it took committed money; it fails and the money goes back", async () => {
    live();
    app.store.addCredit({ id: "c-coin", strategyId: s.id, walletId: w.id, depositId: null, asset: NATIVE, amount: (E18 / 2n).toString() });
    // As much as the fee leaves now; by the time it is signed the network fee has risen.
    const res = await call<Execution>("POST", "/api/withdraw", { ...body((E18 * 99n) / 100n), asset: NATIVE, spendCommitted: { password: PASSWORD } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(app.store.openCredits(s.id).some((c) => c.id === "c-coin")).toBe(false);
    const fee = E18 / 50n;
    vi.spyOn(app.chains.mock, "estimateTransferFee").mockResolvedValue({ fee, maxFee: fee } as never);
    const done = await app.executor.drive(res.body.id);
    expect(done.status).toBe("failed");
    expect(done.txs).toHaveLength(0);
    expect(app.store.openCredits(s.id).some((c) => c.id === "c-coin")).toBe(true);
  });

  it("retrying a failed withdrawal checks the free balance again: its money may be a strategy's by now", async () => {
    const res = await call<Execution>("POST", "/api/withdraw", body(USD(4)));
    app.store.updateExecution(res.body.id, { status: "failed", error: "rate limited" });
    // Meanwhile the owner funded the strategy from the wallet's free money.
    app.store.addCredit({ id: "c-funded", strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: USD(2).toString() });
    const retry = await call<Err>("POST", `/api/executions/${res.body.id}/retry`);
    expect(retry.status).toBe(409);
    expect(retry.body.error).toBe("committed_funds");
    expect(app.store.getExecution(res.body.id)?.status).toBe("failed");
  });

  it("a token no strategy or deposit ever touched: its whole balance is free, as before", async () => {
    app.chains.mock.injectDeposit(w.address, mETH, E18);
    expect((await call("POST", "/api/withdraw", { ...body(E18), asset: mETH })).status).toBe(200);
    // The first one is in flight: nothing of it is left, free or credited.
    expect((await call<Err>("POST", "/api/withdraw", { ...body(1n), asset: mETH })).body.error).toBe("not_available");
  });

  it("the chain's coin pays its own fee out of the free part: what the fee needs is not strategies' money either", async () => {
    // 1 ETH on the wallet, 0.9 of it a strategy's: 0.1 is free, and the fee must come out of it.
    app.store.addCredit({ id: "c-eth", strategyId: s.id, walletId: w.id, depositId: null, asset: NATIVE, amount: ((E18 * 9n) / 10n).toString() });
    const res = await call<Err>("POST", "/api/withdraw", { ...body(E18 / 10n), asset: NATIVE });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("committed_funds");
    expect((await call("POST", "/api/withdraw", { ...body(E18 / 20n), asset: NATIVE })).status).toBe(200);
  });

  it("a strategy whose credits an open withdrawal took is not archived until it settles", async () => {
    live();
    await call<Execution>("POST", "/api/withdraw", body(USD(5), { spendCommitted: { password: PASSWORD } }));
    for (const c of app.store.openCredits(s.id)) app.store.consumeCredits([c.id], `ignored:${c.id}`);
    expect(() => archiveStrategy(app.store, app.store.getStrategy(s.id)!)).toThrow(/withdrawal that took this strategy/);
  });

  it("given up as expired: its money stays reserved, the strategy waits, and the owner's verified repair returns it once", async () => {
    live();
    const res = await call<Execution>("POST", "/api/withdraw", body(USD(5), { spendCommitted: { password: PASSWORD } }));
    // As the executor gives up a transfer whose signature the node no longer knows: failed, settled in the same write.
    const expired = app.store.transaction(() => {
      const e = app.store.updateExecution(res.body.id, {
        status: "failed",
        error: "Transaction expired before inclusion",
        txs: [{ label: "transfer", state: "expired", signed: { hash: "0xdead", raw: "", validity: {} } }],
      });
      expect(settleUnspent(app.store, e, "expired")).toMatchObject({ returned: 0n });
      return e;
    });
    // The 5 may still be on the wallet, but they may also have left: none of it is free, with or without an API key.
    expect((await call<Err>("POST", "/api/withdraw", body(1n))).body.error).toBe("committed_funds");
    for (const c of app.store.openCredits(s.id)) app.store.consumeCredits([c.id], `ignored:${c.id}`);
    expect(() => archiveStrategy(app.store, app.store.getStrategy(s.id)!)).toThrow(/withdrawal that took this strategy/);
    app.store.db.prepare("UPDATE credits SET batch_id = NULL WHERE batch_id LIKE 'ignored:%'").run();

    // A funding of a strategy can't take it either: with it back, the credits would be more than the wallet holds.
    const funding = (await fundingSources(app, app.store.getStrategy(s.id)!)).find((f) => f.asset === mUSD);
    expect(funding?.available ?? "0").toBe("0");
    const plan = await call<RepairResult>("GET", "/api/diagnostics/reconciliation/repair-plan");
    expect(plan.body.skipped).toEqual([{ executionId: expired.id, reason: expect.stringMatching(/expiredVerified/) }]);
    const repair = (verified: boolean) =>
      call<RepairResult>("POST", "/api/diagnostics/reconciliation/repair", {
        executionIds: [expired.id],
        ...(verified ? { expiredVerified: [expired.id] } : {}),
        confirm: REPAIR_CONFIRMATION,
      });
    expect((await repair(false)).body.applied).toBe(0);
    expect((await repair(true)).body).toMatchObject({ applied: 1, items: [{ executionId: expired.id, amount: USD(1).toString() }] });
    expect((await repair(true)).body.applied).toBe(0);
    expect(openSum()).toBe(USD(6));
    expect(app.store.listEvents({ type: "withdraw.returned", limit: 5 })).toHaveLength(1);
    // Funding and one-time runs read the same free balance: nothing of the stuck withdrawal was free to them either.
    expect(openSum()).toBeLessThanOrEqual(USD(10));
    // Resolved: the 4 are free again.
    expect((await call("POST", "/api/withdraw", body(USD(4)))).status).toBe(200);
  });

  it("a manual bridge's money is not free from its approval until its burn is mined", async () => {
    for (const state of ["APPROVED", "SOURCE_SUBMITTED", "RECOVERY_REQUIRED"] as const) {
      const op = insertBridgeOp(app.store, {
        adapter: "cctp-v2",
        sourceChain: "mock",
        destChain: "mock",
        sourceWalletId: w.id,
        destWalletId: w.id,
        recipient: w.address,
        sourceAsset: mUSD,
        destAsset: mUSD,
        amount: USD(4).toString(),
        plan: { adapter: "cctp-v2", speed: "standard", minFinalityThreshold: 2000, maxFee: "0", minReceive: "0", buy: null, maxWaitSec: 1 } as never,
        createdBy: "owner",
      });
      app.store.db.prepare("UPDATE bridge_ops SET state = ? WHERE id = ?").run(state, op.id);
      expect((await call<Err>("POST", "/api/withdraw", body(1n))).body.error, state).toBe("committed_funds");
      app.store.db.prepare("DELETE FROM bridge_ops WHERE id = ?").run(op.id);
    }
    expect((await call("POST", "/api/withdraw", body(1n))).status).toBe(200);
  });

  it("a token's network fee comes out of the free coin: strategies' coin pays it only when the owner takes it with the password", async () => {
    live();
    app.store.addCredit({ id: "c-gas", strategyId: s.id, walletId: w.id, depositId: null, asset: NATIVE, amount: E18.toString() });
    const plain = await call<Err>("POST", "/api/withdraw", body(USD(1)));
    expect(plain.status).toBe(409);
    expect(plain.body.error).toBe("fee_not_free");
    const res = await call<Execution>("POST", "/api/withdraw", body(USD(1), { spendCommitted: { password: PASSWORD } }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(sumOf(NATIVE)).toBe(E18 - FEE);
    expect(openSum()).toBe(USD(6));
    expect(app.store.listEvents({ type: "withdraw.committed", limit: 5 })[0]!.data).toMatchObject({ committedFee: FEE.toString() });
    expect((await call("POST", `/api/executions/${res.body.id}/cancel`)).status).toBe(200);
    expect(sumOf(NATIVE)).toBe(E18);
    expect(
      app.store
        .openCredits(s.id)
        .filter((c) => c.asset === NATIVE)
        .map((c) => c.id),
    ).toEqual(["c-gas"]);
  });

  it("a transfer an agent asks for needs its fees in free coin too", async () => {
    app.store.addCredit({ id: "c-gas", strategyId: s.id, walletId: w.id, depositId: null, asset: NATIVE, amount: (E18 - FEE).toString() });
    const hold = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Hold" })).body;
    const ask = (assets: { asset: string; amount: string }[]) =>
      call<Err>("POST", "/api/transfer-requests", { fromWalletId: w.id, toWalletId: hold.id, assets });
    // One transfer's fee is free, two aren't.
    expect((await ask([{ asset: mUSD, amount: "1" }])).status).toBe(200);
    const two = await ask([
      { asset: mUSD, amount: "1" },
      { asset: NATIVE, amount: "1" },
    ]);
    expect(two.status).toBe(409);
    expect(two.body.error).toBe("fee_not_free");
  });

  it.each([
    ["rejected", () => call("POST", `/api/transfer-requests/${requestId}/reject`), "request_rejected"],
    ["stopped", async () => void app.store.updateSettings({ killSwitch: true }), "kill_switch"],
  ])("a transfer %s while its approval waits for the network fee sends nothing", async (_what, meanwhile, error) => {
    const hold = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Hold" })).body;
    requestId = (
      await call<{ id: string }>("POST", "/api/transfer-requests", { fromWalletId: w.id, toWalletId: hold.id, assets: [{ asset: mUSD, amount: "1" }] })
    ).body.id;
    const estimate = app.chains.mock.estimateTransferFee.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "estimateTransferFee").mockImplementationOnce(async (...args) => {
      await meanwhile();
      return estimate(...args);
    });
    const before = executions();
    const approve = await call<Err>("POST", `/api/transfer-requests/${requestId}/approve`);
    expect(approve.status).toBe(409);
    expect(approve.body.error).toBe(error);
    expect(executions()).toBe(before);
    expect((await call<{ status: string }>("GET", `/api/transfer-requests/${requestId}`)).body.status).not.toBe("approved");
  });

  it("the coin with less free than its fee: what strategies' coin pays toward the fee is taken with the amount", async () => {
    live();
    app.store.addCredit({ id: "c-gas", strategyId: s.id, walletId: w.id, depositId: null, asset: NATIVE, amount: (E18 - 1000n).toString() });
    const res = await call<Execution>("POST", "/api/withdraw", { ...body(E18 / 10n), asset: NATIVE, spendCommitted: { password: PASSWORD } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const committed = E18 / 10n + FEE - 1000n;
    expect(app.store.getExecution(res.body.id)!.params.committed).toMatchObject({ amount: committed.toString() });
    expect(sumOf(NATIVE)).toBe(E18 - 1000n - committed);
  });

  it("a password the vault refuses is 'wrong', whatever the vault said", async () => {
    live();
    vi.spyOn(app.vault, "verifyPassword").mockRejectedValue(new Error("scrypt: N=2^17 header 0x01 mismatch"));
    const res = await call<Err>("POST", "/api/withdraw", body(USD(5), { spendCommitted: { password: "nope" } }));
    expect(res.status).toBe(403);
    expect(res.body.message).toBe("Wrong master password");
  });

  it("a manual bridge never signs while the wallet's credits are more than its balance, its own share or not", async () => {
    // 10 on the wallet, 6 + 8 credited: 4 short. An approved bridge of 4 adds its own share back, but nothing of it is free.
    app.store.addCredit({ id: "c-over", strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: USD(8).toString() });
    const op = insertBridgeOp(app.store, {
      adapter: "cctp-v2",
      sourceChain: "mock",
      destChain: "mock",
      sourceWalletId: w.id,
      destWalletId: w.id,
      recipient: w.address,
      sourceAsset: mUSD,
      destAsset: mUSD,
      amount: USD(4).toString(),
      plan: { adapter: "cctp-v2", speed: "standard", minFinalityThreshold: 2000, maxFee: "0", minReceive: "0", buy: null, maxWaitSec: 1 } as never,
      createdBy: "owner",
    });
    app.store.db.prepare("UPDATE bridge_ops SET state = 'APPROVED' WHERE id = ?").run(op.id);
    const engine = app.bridge as unknown as { shortOfFree(w: unknown, a: string, n: bigint, id: string | null, lane?: boolean): Promise<bigint | null> };
    expect(await engine.shortOfFree(app.store.getWallet(w.id), mUSD, USD(4), op.id)).toBe(0n);
  });

  it("a stuck token withdrawal keeps the strategies' coin it took for its fee reserved too", async () => {
    live();
    app.store.addCredit({ id: "c-gas", strategyId: s.id, walletId: w.id, depositId: null, asset: NATIVE, amount: E18.toString() });
    const res = await call<Execution>("POST", "/api/withdraw", body(USD(1), { spendCommitted: { password: PASSWORD } }));
    app.store.transaction(() => {
      const e = app.store.updateExecution(res.body.id, {
        status: "failed",
        txs: [{ label: "transfer", state: "expired", signed: { hash: "0xdead", raw: "", validity: {} } }],
      });
      settleUnspent(app.store, e, "expired");
    });
    const coin = (await walletResiduals(app, app.store.getWallet(w.id)!)).assets.find((a) => a.asset === NATIVE)!;
    expect(BigInt(coin.inFlight)).toBe(FEE);
  });

  it("sent: what it took of strategies' coin for the fee beyond the fee actually paid goes back to them", async () => {
    live();
    app.store.addCredit({ id: "c-gas", strategyId: s.id, walletId: w.id, depositId: null, asset: NATIVE, amount: E18.toString() });
    // Kept for the fee when it was queued: twice what the transfer turns out to cost.
    const estimate = vi.spyOn(app.chains.mock, "estimateTransferFee").mockResolvedValue({ fee: FEE, maxFee: 2n * FEE } as never);
    const res = await call<Execution>("POST", "/api/withdraw", body(USD(1), { spendCommitted: { password: PASSWORD } }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(sumOf(NATIVE)).toBe(E18 - 2n * FEE);
    estimate.mockRestore();
    const done = await app.executor.drive(res.body.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(BigInt(done.feeNative ?? "0")).toBe(FEE);
    expect(sumOf(NATIVE)).toBe(E18 - FEE);
    const ledger = reconcileStrategy(app.store, s.id)!.assets.find((a) => a.asset === NATIVE)!;
    expect(ledger).toMatchObject({ withdrawn: FEE.toString(), unexplained: "0" });
  });

  describe("a transfer that landed while the withdrawal was not confirmed (a contract wallet's two transactions)", () => {
    const stuck = async () => {
      live();
      const res = await call<Execution>("POST", "/api/withdraw", body(USD(5), { spendCommitted: { password: PASSWORD } }));
      return app.store.transaction(() => {
        const e = app.store.updateExecution(res.body.id, {
          status: "failed",
          txs: [
            { label: "transfer", state: "confirmed", signed: { hash: "0x01", raw: "", validity: {} } },
            { label: "transfer", state: "failed", signed: { hash: "0x02", raw: "", validity: {} } },
          ],
        });
        settleUnspent(app.store, e, "failed");
        return e;
      });
    };
    const repair = (id: string, verdict: "expiredVerified" | "sentVerified") =>
      call<RepairResult>("POST", "/api/diagnostics/reconciliation/repair", { executionIds: [id], [verdict]: [id], confirm: REPAIR_CONFIRMATION });
    const inFlight = async () => (await walletResiduals(app, app.store.getWallet(w.id)!)).assets.find((a) => a.asset === mUSD)!.inFlight;

    it("the owner found it sent: the credits stay taken and its amount is no longer held", async () => {
      const e = await stuck();
      expect((await call<RepairResult>("GET", "/api/diagnostics/reconciliation/repair-plan")).body.skipped.map((x) => x.executionId)).toContain(e.id);
      expect(await inFlight()).toBe(USD(5).toString());
      expect((await repair(e.id, "sentVerified")).body.applied).toBe(1);
      expect(openSum()).toBe(USD(5));
      expect(await inFlight()).toBe("0");
      expect((await repair(e.id, "expiredVerified")).body.applied).toBe(0);
      expect(reconcileStrategy(app.store, s.id)!.assets.find((a) => a.asset === mUSD)).toMatchObject({ withdrawn: USD(1).toString(), unexplained: "0" });
    });

    it("the owner found nothing sent: the credits come back once", async () => {
      const e = await stuck();
      expect((await repair(e.id, "expiredVerified")).body.applied).toBe(1);
      expect(openSum()).toBe(USD(6));
      expect(await inFlight()).toBe("0");
      expect((await repair(e.id, "sentVerified")).body.applied).toBe(0);
    });
  });

  it("the coin past its free part: strategies pay the whole fee reserve, and what the fee didn't use goes back to them", async () => {
    live();
    // 1 ETH, half of it a strategy's: 0.5 is free, and the reserve (3 fees) comes out of it.
    app.store.addCredit({ id: "c-eth", strategyId: s.id, walletId: w.id, depositId: null, asset: NATIVE, amount: (E18 / 2n).toString() });
    const estimate = vi.spyOn(app.chains.mock, "estimateTransferFee").mockResolvedValue({ fee: FEE, maxFee: 3n * FEE } as never);
    const amount = E18 / 2n + E18 / 100n;
    const res = await call<Execution>("POST", "/api/withdraw", { ...body(amount), asset: NATIVE, spendCommitted: { password: PASSWORD } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // amount − (free − reserve): the strategies' coin pays the whole reserve.
    expect(sumOf(NATIVE)).toBe(E18 / 2n - (E18 / 100n + 3n * FEE));
    estimate.mockRestore();
    const done = await app.executor.drive(res.body.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    // It cost one fee: two of the three come back.
    expect(sumOf(NATIVE)).toBe(E18 / 2n - E18 / 100n - FEE);
  });

  it("closing a strategy and sending its pot off the wallet needs the transfers' fees in free coin, checked before anything closes", async () => {
    app.store.addCredit({ id: "c-gas", strategyId: s.id, walletId: w.id, depositId: null, asset: NATIVE, amount: E18.toString() });
    const close = () => call<Err>("POST", `/api/strategies/${s.id}/close`, { pot: { action: "send", to: COLD }, confirm: CLOSE_CONFIRMATION });
    const refused = await close();
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.error).toBe("fee_not_free");
    expect(app.store.getStrategy(s.id)!.lifecycle).not.toBe("closing");
    expect(executions()).toBe(0);
    // With the coin free again (another strategy's credit gone), the same close goes through and queues the sends.
    app.store.db.prepare("DELETE FROM credits WHERE id = 'c-gas'").run();
    expect((await close()).status).toBe(200);
    expect(executions()).toBeGreaterThan(0);
  });

  it("a queued withdrawal keeps its network fee: two never count on the same free coin", async () => {
    // Free coin for one transfer's fee, and a half more.
    app.store.addCredit({ id: "c-gas", strategyId: s.id, walletId: w.id, depositId: null, asset: NATIVE, amount: (E18 - (FEE * 3n) / 2n).toString() });
    const first = await call<Execution>("POST", "/api/withdraw", body(USD(1)));
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const coin = (await walletResiduals(app, app.store.getWallet(w.id)!)).assets.find((a) => a.asset === NATIVE)!;
    expect(coin).toMatchObject({ inFlight: FEE.toString(), free: (FEE / 2n).toString() });
    const second = await call<Err>("POST", "/api/withdraw", body(USD(1)));
    expect(second.status).toBe(409);
    expect(second.body.error).toBe("fee_not_free");
    // Nothing was sent: the fee is free again with the amount.
    await call("POST", `/api/executions/${first.body.id}/cancel`);
    expect((await call("POST", "/api/withdraw", body(USD(1)))).status).toBe(200);
  });

  it("a withdrawal of the coin counts its fee beside its amount", async () => {
    expect((await call("POST", "/api/withdraw", body(E18 / 2n, { asset: NATIVE }))).status).toBe(200);
    const coin = (await walletResiduals(app, app.store.getWallet(w.id)!)).assets.find((a) => a.asset === NATIVE)!;
    expect(coin.free).toBe((E18 / 2n - FEE).toString());
  });

  it("the estimates leave room for assets sent together: a token, then all of the coin beside both fees", async () => {
    const estimate = async (asset: string) => (await call<WithdrawEstimate>("GET", `/api/wallets/${w.id}/withdraw-estimate?asset=${asset}&to=${COLD}`)).body;
    const [token, coin] = [await estimate(mUSD), await estimate(NATIVE)];
    expect((await call("POST", "/api/withdraw", body(USD(1)))).status).toBe(200);
    const all = BigInt(coin.max) - BigInt(token.reserve);
    expect((await call<Err>("POST", "/api/withdraw", body(all + 1n, { asset: NATIVE }))).body.error).toBe("not_available");
    expect((await call("POST", "/api/withdraw", body(all, { asset: NATIVE }))).status).toBe(200);
  });

  it("a manual buy spends only the free balance too", async () => {
    const res = await call<Err>("POST", "/api/trade/execute", {
      walletId: w.id,
      assetIn: mUSD,
      assetOut: mBTC,
      amountIn: USD(5).toString(),
      slippageBps: 100,
      dex: "auto",
      confirm: true,
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("committed_funds");
  });

  const buy = (amountIn: bigint, over: Record<string, unknown> = {}) => ({
    walletId: w.id,
    assetIn: mUSD,
    assetOut: mBTC,
    amountIn: amountIn.toString(),
    slippageBps: 100,
    dex: "auto",
    confirm: true,
    ...over,
  });
  /** A manual buy's own fee on the mock chain: a swap and the approval before it, each at the standard level. */
  const BUY_FEE = 4n * FEE;
  const creditCoin = (amount: bigint) =>
    app.store.addCredit({ id: "c-gas", strategyId: s.id, walletId: w.id, depositId: null, asset: NATIVE, amount: amount.toString() });

  it("a manual buy never pays its network fee from strategies' coin", async () => {
    creditCoin(E18);
    const res = await call<Err>("POST", "/api/trade/execute", buy(USD(1)));
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe("fee_not_free");
    expect(executions()).toBe(0);
    app.store.db.prepare("UPDATE credits SET amount = ? WHERE id = 'c-gas'").run((E18 - BUY_FEE).toString());
    expect((await call("POST", "/api/trade/execute", buy(USD(1)))).status).toBe(200);
  });

  it("a queued manual buy keeps its fee: two never count on the same free coin", async () => {
    creditCoin(E18 - (BUY_FEE * 3n) / 2n);
    expect((await call("POST", "/api/trade/execute", buy(USD(1)))).status).toBe(200);
    expect((await call<Err>("POST", "/api/trade/execute", buy(USD(1)))).body.error).toBe("fee_not_free");
  });

  it("a manual buy paid in the coin needs its fee beside the amount", async () => {
    creditCoin(E18 / 2n);
    expect((await call<Err>("POST", "/api/trade/execute", buy(E18 / 2n, { assetIn: NATIVE }))).body.error).toBe("fee_not_free");
    expect((await call<Err>("POST", "/api/trade/execute", buy(E18 / 2n + 1n, { assetIn: NATIVE }))).body.error).toBe("committed_funds");
    // The coin is sent as it is: no approval.
    expect((await call("POST", "/api/trade/execute", buy(E18 / 2n - 2n * FEE, { assetIn: NATIVE }))).status).toBe(200);
  });

  it("a manual buy counts the account it opens for what it buys", async () => {
    app.chains.mock.accountRent = 10n * FEE;
    creditCoin(E18 - BUY_FEE);
    expect((await call<Err>("POST", "/api/trade/execute", buy(USD(1)))).body.error).toBe("fee_not_free");
  });

  it("a failed manual buy is not started again on strategies' coin", async () => {
    const first = await call<Execution>("POST", "/api/trade/execute", buy(USD(1)));
    expect(first.status).toBe(200);
    app.store.db.prepare("UPDATE executions SET status = 'failed' WHERE id = ?").run(first.body.id);
    creditCoin(E18);
    const again = await call<Err>("POST", `/api/executions/${first.body.id}/retry`);
    expect(again.body.error).toBe("fee_not_free");
    app.store.db.prepare("DELETE FROM credits WHERE id = 'c-gas'").run();
    expect((await call("POST", `/api/executions/${first.body.id}/retry`)).status).toBe(200);
  });

  it("a manual buy started again keeps the fee it needs now, not the one it was asked for with", async () => {
    const first = await call<Execution>("POST", "/api/trade/execute", buy(USD(1)));
    app.store.db.prepare("UPDATE executions SET status = 'failed' WHERE id = ?").run(first.body.id);
    app.chains.mock.feeMultiplier = 10n;
    creditCoin(E18 - 15n * BUY_FEE);
    expect((await call("POST", `/api/executions/${first.body.id}/retry`)).status).toBe(200);
    expect(app.store.getExecution(first.body.id)!.params.feeReserve).toBe((10n * BUY_FEE).toString());
    expect((await call<Err>("POST", "/api/trade/execute", buy(USD(1)))).body.error).toBe("fee_not_free");
  });

  it("the transfer after a manual buy keeps only what is left of the buy's fee, and never waits for its own", async () => {
    const row = { mode: "live", chain: "mock", walletId: w.id, depositId: null, strategyId: null, toAddress: COLD } as const;
    const bought = app.store.insertExecution({
      ...row,
      kind: "manual_buy",
      status: "confirmed",
      parentId: null,
      assetIn: mUSD,
      assetOut: NATIVE,
      amountIn: "1",
      params: { feeReserve: "100" },
    })!;
    app.store.db.prepare("UPDATE executions SET fee_native = '70' WHERE id = ?").run(bought.id);
    const sent = app.store.insertExecution({
      ...row,
      kind: "forward",
      status: "pending",
      parentId: bought.id,
      assetIn: NATIVE,
      assetOut: null,
      amountIn: "1000",
      params: {},
    })!;
    expect(walletClaims(app.store, w.id).get(NATIVE)).toBe(1030n);
    expect(coinClaimedByOthers(app.store, sent)).toBe(0n);
  });
});

describe("a send of several assets takes only the free balance", () => {
  const GROUP = "send-many-1";
  const group = (items: [asset: string, amount: string][], extra: Record<string, unknown> = {}) => ({
    walletId: w.id,
    to: COLD,
    items: items.map(([asset, amount]) => ({ asset, amount })),
    ...extra,
  });
  const send = <T = SendGroup>(items: [string, string][], extra: Record<string, unknown> = {}) =>
    call<T>("POST", "/api/withdraw/group", group(items, { confirm: true, groupId: GROUP, ...extra }));
  const stateOf = (g: SendGroup) => Object.fromEntries(g.items.map((i) => [i.asset, i.refusal ?? i.state]));
  const drive = async (g: SendGroup) => {
    for (const i of g.items) if (i.executionId) await app.executor.drive(i.executionId);
    return (await call<SendGroup>("GET", `/api/withdraw/group/${GROUP}`)).body;
  };

  it("what is credited is refused by name and the rest goes; the estimate says the same before", async () => {
    live();
    app.chains.mock.injectDeposit(w.address, mETH, E18);
    const items: [string, string][] = [
      [mUSD, USD(5).toString()],
      [mETH, "max"],
      [mBTC, "max"],
    ];
    const estimate = (await call<SendGroupEstimate>("POST", "/api/withdraw/group/estimate", group(items))).body;
    expect(estimate.items.map((i) => [i.asset, i.refusal?.code ?? null, i.refusal?.passwordHelps ?? null, i.free])).toEqual([
      [mUSD, "committed_funds", true, USD(4).toString()],
      [mETH, null, null, E18.toString()],
      [mBTC, "nothing_to_send", false, "0"],
    ]);
    expect(executions()).toBe(0);

    const { body: sent } = await send(items);
    expect(stateOf(sent)).toEqual({ [mUSD]: "committed_funds", [mETH]: "waiting", [mBTC]: "nothing_to_send" });
    expect(sent.items.map((i) => i.asset)).toEqual([mUSD, mETH, mBTC]);
    expect(executions()).toBe(1);
    expect(openSum()).toBe(USD(6));
    expect(await drive(sent)).toMatchObject({ state: "partial", counts: { confirmed: 1, refused: 2 } });
  });

  it("every asset refused: 409 with the first reason, and no group", async () => {
    live();
    const res = await send<Err>([
      [mUSD, USD(5).toString()],
      [mBTC, "max"],
    ]);
    expect(res).toMatchObject({ status: 409, body: { error: "committed_funds" } });
    expect(res.body.message).toContain("4");
    expect(executions()).toBe(0);
    expect((await call("GET", `/api/withdraw/group/${GROUP}`)).status).toBe(404);
  });

  it("with the master password it takes credits of a token and of the coin, once, and the books balance to the fee", async () => {
    live();
    app.store.addCredit({ id: "c-coin", strategyId: s.id, walletId: w.id, depositId: null, asset: NATIVE, amount: (E18 / 2n).toString() });
    const items: [string, string][] = [
      [mUSD, USD(5).toString()],
      [NATIVE, ((E18 * 3n) / 4n).toString()],
    ];
    const wrong = await send<Err>(items, { spendCommitted: { password: "nope" } });
    expect(wrong).toMatchObject({ status: 403, body: { error: "bad_password" } });
    expect(executions()).toBe(0);

    const { body: sent } = await send(items, { spendCommitted: { password: PASSWORD } });
    expect(stateOf(sent)).toEqual({ [mUSD]: "waiting", [NATIVE]: "waiting" });
    // The same request again takes nothing more.
    expect((await send(items, { spendCommitted: { password: PASSWORD } })).body.items.map((i) => i.executionId)).toEqual(sent.items.map((i) => i.executionId));
    expect(openSum()).toBe(USD(5));
    const done = await drive(sent);
    expect(done.state).toBe("done");
    for (const asset of [mUSD, NATIVE])
      expect(
        reconcileStrategy(app.store, s.id)!.assets.find((a) => a.asset === asset),
        asset,
      ).toMatchObject({ unexplained: "0" });
    // The two fees came out of the coin's free part and what the credits gave for them came back.
    expect(sumOf(NATIVE)).toBe(E18 / 4n - 2n * FEE);
  });

  it("nothing sent of an asset gives back what it took, and leaves the others alone", async () => {
    live();
    app.chains.mock.injectDeposit(w.address, mETH, E18);
    const { body: sent } = await send(
      [
        [mUSD, USD(5).toString()],
        [mETH, "max"],
      ],
      { spendCommitted: { password: PASSWORD } },
    );
    expect(openSum()).toBe(USD(5));
    expect((await call("POST", `/api/executions/${sent.items[0]!.executionId}/cancel`)).status).toBe(200);
    expect(openSum()).toBe(USD(6));
    const done = await drive(sent);
    expect(stateOf(done)).toEqual({ [mUSD]: "failed", [mETH]: "confirmed" });
    expect(done.items.map((i) => i.canRetry)).toEqual([false, false]);
  });

  it("paper mode takes no strategy's money, whatever the password", async () => {
    const res = await send<Err>([[mUSD, USD(5).toString()]], { spendCommitted: { password: PASSWORD } });
    expect(res).toMatchObject({ status: 409, body: { error: "committed_funds" } });
    expect(openSum()).toBe(USD(6));
  });

  it("a new recipient needs the password, once for both questions, and is saved when asked", async () => {
    live();
    const NEW = "0x2222222222222222222222222222222222222222";
    const verify = vi.spyOn(app.vault, "verifyPassword");
    const items: [string, string][] = [[mUSD, USD(5).toString()]];
    expect((await send<Err>(items, { to: NEW })).body.error).toBe("not_in_address_book");
    const res = await send(items, { to: NEW, confirmNewAddress: { password: PASSWORD, saveAs: "New" }, spendCommitted: { password: PASSWORD } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(app.store.getExecution(res.body.items[0]!.executionId!)!.toAddress).toBe(NEW);
  });

  it("the same id with another recipient, amount or asset is another send: refused, and nothing is queued", async () => {
    live();
    await send([[mUSD, USD(1).toString()]]);
    for (const items of [[[mUSD, USD(2).toString()]], [[NATIVE, USD(1).toString()]], [[mUSD, "max"]]] as [string, string][][])
      expect(await send<Err>(items)).toMatchObject({ status: 409, body: { error: "group_differs" } });
    expect(executions()).toBe(1);
  });

  it("two of the same request at once make one group", async () => {
    live();
    const [a, b] = await Promise.all([send([[mUSD, "max"]]), send([[mUSD, "max"]])]);
    expect(a.body.items[0]!.executionId).toBe(b.body.items[0]!.executionId);
    expect(executions()).toBe(1);
  });

  it("a switch or the address book changed while the chain answered: nothing is sent", async () => {
    live();
    const facts = app.chains.mock.transferFacts.bind(app.chains.mock);
    const meanwhile = (change: () => void) =>
      vi.spyOn(app.chains.mock, "transferFacts").mockImplementationOnce(async (...a) => {
        const out = await facts(...a);
        change();
        return out;
      });
    meanwhile(() => app.store.updateSettings({ tradingMode: "paper" }));
    expect((await send<Err>([[mUSD, "max"]])).status).toBe(409);
    live();
    expect(executions()).toBe(0);
    // The address book is asked again before the signature.
    meanwhile(() => app.store.setKv(BOOK_KEY, []));
    const done = await drive((await send([[mUSD, "max"]])).body);
    expect(done).toMatchObject({ state: "failed", transactions: [] });
  });

  it("refuses what is no send at all: an asset twice, the wallet itself, a burn address", async () => {
    const bad = async (extra: Record<string, unknown>, items: [string, string][] = [[mUSD, "max"]]) => (await send<Err>(items, extra)).body.error;
    expect(
      await bad({}, [
        [mUSD, "1"],
        [mUSD, "2"],
      ]),
    ).toBe("duplicate_asset");
    expect(await bad({ to: w.address })).toBe("same_wallet");
    expect(await bad({ to: "0x000000000000000000000000000000000000dEaD" })).toBe("blocked_address");
    expect(await bad({ to: "0x-not-an-address-at-all" })).toBe("bad_address");
    expect(await bad({ walletId: "nope" })).toBe("not_found");
    expect(executions()).toBe(0);
  });
});

describe("taking an address out of the book", () => {
  const NEW = "0x2222222222222222222222222222222222222222";
  const REMOVED = "Cancelled: the recipient was removed from the address book";
  const entryOf = async (address: string) =>
    (await call<{ id: string; address: string }[]>("GET", "/api/address-book")).body.find((e) => e.address === address)!;
  const remove = async (address: string) => call<{ ok: true; cancelled: number }>("DELETE", `/api/address-book/${(await entryOf(address)).id}`);
  const add = (address: string) => call("POST", "/api/address-book", { chain: "mock", address, label: "Saved", password: PASSWORD });
  const withdraw = async (amount: bigint, extra: Record<string, unknown> = {}) => {
    const res = await call<Execution>("POST", "/api/withdraw", body(amount, extra));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.id;
  };
  const statusOf = (id: string) => app.store.getExecution(id)!.status;
  const put = (id: string, status: string) => app.store.db.prepare("UPDATE executions SET status = ? WHERE id = ?").run(status, id);

  it("cancels the withdrawals to it that aren't signed yet, says how many, and what they took of strategies is theirs again", async () => {
    live();
    app.chains.mock.injectDeposit(w.address, mETH, E18);
    const taking = await withdraw(USD(5), { spendCommitted: { password: PASSWORD } });
    expect(openSum()).toBe(USD(5));
    const group = await call<SendGroup>("POST", "/api/withdraw/group", {
      walletId: w.id,
      to: COLD,
      items: [
        { asset: mETH, amount: "1000" },
        { asset: NATIVE, amount: "1000" },
      ],
      confirm: true,
      groupId: "send-to-cold",
    });
    const [held, quoted] = group.body.items.map((i) => i.executionId!) as [string, string];
    put(held, "held");
    put(quoted, "quoted");
    const seen: string[] = [];
    app.bus.subscribe((e) => void (e.type === "execution" && seen.push(e.execution.id)));

    expect(await remove(COLD)).toEqual({ status: 200, body: { ok: true, cancelled: 3 } });
    for (const id of [taking, held, quoted]) expect(app.store.getExecution(id)).toMatchObject({ status: "cancelled", error: REMOVED });
    expect(openSum()).toBe(USD(6));
    expect(seen.sort()).toEqual([taking, held, quoted].sort());
    // Nobody finds one to send later, and the address is a new one again.
    expect((await call<Err>("POST", "/api/withdraw", body(USD(1)))).body.error).toBe("not_in_address_book");
  });

  it("what is signed, sent or over stays as it is", async () => {
    const states = ["simulated", "signed", "submitted", "confirmed", "failed"];
    const ids: string[] = [];
    for (const state of states) {
      const id = await withdraw(USD(0.1));
      put(id, state);
      ids.push(id);
    }
    expect((await remove(COLD)).body).toEqual({ ok: true, cancelled: 0 });
    expect(ids.map(statusOf)).toEqual(states);
  });

  it("what goes elsewhere stays: to another address, to the same one on another network", async () => {
    await add(NEW);
    const other = await withdraw(USD(1), { to: NEW });
    const elsewhere = await withdraw(USD(1));
    app.store.db.prepare("UPDATE executions SET chain = 'bsc' WHERE id = ?").run(elsewhere);
    expect((await remove(COLD)).body.cancelled).toBe(0);
    expect([other, elsewhere].map(statusOf)).toEqual(["pending", "pending"]);
  });

  it("one of the own wallets still gets what was sent to it", async () => {
    const home = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Home" })).body;
    await add(home.address);
    const id = await withdraw(USD(1), { to: home.address });
    expect((await remove(home.address.toLowerCase())).body.cancelled).toBe(0);
    expect(statusOf(id)).toBe("pending");
  });

  it("a send confirmed by password as a new address never needed the book; one that saved it, or came after, did", async () => {
    const confirmed = await withdraw(USD(1), { to: NEW, confirmNewAddress: { password: PASSWORD } });
    const saved = await withdraw(USD(1), { to: NEW, confirmNewAddress: { password: PASSWORD, saveAs: "New" } });
    const after = await withdraw(USD(1), { to: NEW });
    expect((await remove(NEW)).body.cancelled).toBe(2);
    expect([confirmed, saved, after].map(statusOf)).toEqual(["pending", "cancelled", "cancelled"]);
  });
});
