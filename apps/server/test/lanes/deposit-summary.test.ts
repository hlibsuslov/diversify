import type { ActivityFeedPage, BridgeOp, BridgeState, Deposit, DepositSplit, DepositSummary } from "@diversify/shared";
import { afterEach, describe, expect, it } from "vitest";
import { insertBridgeOp, laneBatchId, listBridgeOps, usualTransferSec } from "../../src/db/bridge-store.ts";
import { creditConversion } from "../../src/engine/conversion.ts";
import { settleUnspent } from "../../src/engine/settlement.ts";
import { queueWithdrawal } from "../../src/engine/withdrawals.ts";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { directWorld, reservedElsewhere, solToken, units, type DirectWorld } from "./direct-rig.ts";
import { ethUsdc, FakeRelay, laneWorld, usd } from "./funder-rig.ts";
import { depositOf, stable } from "./rig.ts";

// "Bought" is said of confirmed buys alone, and a page of deposits says what became of each in a fixed number of reads.

let w: DirectWorld;
afterEach(() => w.rig.close());
const store = () => w.rig.app.store;
const none: DepositSummary = { takenUsd: 0, boughtUsd: 0, buyingUsd: 0, waitingUsd: 0, keptUsd: 0, needsYouUsd: 0, untracedUsd: 0 };
const list = async () => (await w.rig.call<{ items: Deposit[] }>("GET", "/api/deposits?limit=50")).body.items;
const summary = async (id: string) => (await list()).find((d) => d.id === id)?.summary;
const parts = async (id: string) =>
  ((await w.rig.call<DepositSplit>("GET", `/api/deposits/${id}/split`)).body.strategies[0]?.parts ?? []).map((p) => [p.chain, p.status, p.usd]);

/** A deposit with its value, as the monitor stores it. */
function put(on: "sol" | "bnb", dollars: number): string {
  const id = w.deposit(on, dollars);
  store().setDepositUsd(id, dollars);
  return id;
}

/** A batch on Solana that takes everything spendable there and hands `usd` to one buy each. */
function batch(buys: number[], over: { cashBps?: number; on?: "sol" | "bnb"; params?: Record<string, unknown>; assetOut?: string } = {}) {
  const on = w[over.on ?? "sol"];
  const credits = store().spendableCredits(w.strategy.id, on.id);
  const asset = credits[0]!.asset;
  const total = credits.reduce((n, c) => n + BigInt(c.amount), 0n);
  const id = `b${Math.random().toString(36).slice(2)}`;
  store().consumeCredits(
    credits.map((c) => c.id),
    id,
  );
  const cashBps = over.cashBps ?? 0;
  store().insertBatch({
    id,
    strategyId: w.strategy.id,
    basketId: null,
    totalUsd: Number(total) / 1e6,
    plan: {
      legs: [
        { token: solToken(0), shareBps: 10_000 - cashBps, targetWeightBps: 10_000 - cashBps },
        ...(cashBps ? [{ token: "cash", shareBps: cashBps, targetWeightBps: cashBps }] : []),
      ],
      pot: { [asset]: total.toString() },
    },
  });
  const ids = buys.map(
    (usd, i) =>
      store().insertExecution({
        kind: "auto_buy",
        mode: "paper",
        status: "pending",
        depositId: null,
        parentId: null,
        toAddress: null,
        chain: on.chain,
        walletId: on.id,
        strategyId: w.strategy.id,
        batchId: id,
        assetIn: asset,
        assetOut: over.assetOut ?? solToken(i),
        amountIn: units(on.chain, usd).toString(),
        params: over.params,
      })!.id,
  );
  return { id, ids, status: (n: number, s: string) => store().db.prepare("UPDATE executions SET status = ? WHERE id = ?").run(s, ids[n]!) };
}

describe("a deposit's summary", () => {
  it("waiting, then buying, then bought as each buy is confirmed, and waiting again for one that gave its money back", async () => {
    w = await directWorld({ on: false });
    const id = put("sol", 10);
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, waitingUsd: 10 });
    const b = batch([6, 4]);
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, buyingUsd: 10 });
    expect(await parts(id)).toEqual([["solana", "buying", 10]]);
    b.status(0, "confirmed");
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, boughtUsd: 6, buyingUsd: 4 });
    b.status(1, "failed");
    store().addCredit({
      strategyId: w.strategy.id,
      walletId: w.sol.id,
      depositId: null,
      sourceExecutionId: b.ids[1],
      asset: stable("solana", "USDT"),
      amount: units("solana", 4).toString(),
    });
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, boughtUsd: 6, waitingUsd: 4 });
    expect(await parts(id)).toEqual([
      ["solana", "bought", 6],
      ["solana", "returned", 4],
    ]);
  });

  it("the stablecoin share of a batch is kept, and a token the batch couldn't buy waits: neither is bought", async () => {
    w = await directWorld({ on: false });
    const id = put("sol", 10);
    const b = batch([5], { cashBps: 2_000 });
    b.status(0, "confirmed");
    store().addCredit({
      strategyId: w.strategy.id,
      walletId: w.sol.id,
      depositId: null,
      asset: stable("solana", "USDT"),
      amount: units("solana", 3).toString(),
      reservedFor: solToken(1),
      sourceBatchId: b.id,
    });
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, boughtUsd: 5, keptUsd: 2, waitingUsd: 3 });
  });

  it("money owed or moving waits; a transfer that asks for approval or has stopped needs the owner", async () => {
    w = await directWorld();
    const id = put("sol", 10); // 3 owed to BNB Smart Chain
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, waitingUsd: 10 });
    const owed = reservedElsewhere(w);
    const op = laneOp("PLANNED");
    store().consumeCredits(
      owed.map((c) => c.id),
      laneBatchId(op),
    );
    const state = (s: BridgeState) => store().db.prepare("UPDATE bridge_ops SET state = ? WHERE id = ?").run(s, op);
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, waitingUsd: 7, needsYouUsd: 3 });
    state("BRIDGE_PENDING");
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, waitingUsd: 10 });
    state("RECOVERY_REQUIRED");
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, waitingUsd: 7, needsYouUsd: 3 });
  });

  it("money that came back from a buy is what the next buy made of it, however often it went round", async () => {
    w = await directWorld({ on: false });
    const id = w.deposit("sol", 10);
    store().setDepositUsd(id, 10);
    for (let round = 0; round < 40; round++) {
      const b = batch([10]);
      b.status(0, "failed");
      settleUnspent(store(), store().getExecution(b.ids[0]!)!, "no route");
    }
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, waitingUsd: 10 });
    const last = batch([10]);
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, buyingUsd: 10 });
    last.status(0, "confirmed");
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, boughtUsd: 10 });
    expect(await parts(id)).toEqual([["solana", "bought", 10]]);
  });

  it("two deposits whose returned money was bought together are each bought once", async () => {
    w = await directWorld({ on: false });
    const [a, b] = [put("sol", 6), put("sol", 3)];
    const first = batch([6, 3]);
    first.status(0, "confirmed");
    first.status(1, "failed");
    settleUnspent(store(), store().getExecution(first.ids[1]!)!, "x");
    const c = put("sol", 3);
    batch([6]).status(0, "confirmed");
    for (const [id, usd] of [
      [a, 6],
      [b, 3],
      [c, 3],
    ] as const)
      expect(await summary(id)).toEqual({ ...none, takenUsd: usd, boughtUsd: usd });
  });

  it("money that arrived is what the other chain's buys made of it; an arrival the books don't have can't be followed", async () => {
    w = await directWorld();
    const id = put("sol", 10);
    const owed = reservedElsewhere(w);
    const op = laneOp("DELIVERED");
    store().consumeCredits(
      owed.map((c) => c.id),
      laneBatchId(op),
    );
    batch([7]).status(0, "confirmed");
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, boughtUsd: 7, untracedUsd: 3 });
    store().addCredit({
      strategyId: w.strategy.id,
      walletId: w.bnb.id,
      depositId: null,
      asset: stable("bsc", "USDT"),
      amount: units("bsc", 2.98).toString(),
      transferredFrom: op,
    });
    expect(await parts(id)).toEqual([
      ["solana", "bought", 7],
      ["bsc", "arrived", 3],
    ]);
    batch([2.98], { on: "bnb" }).status(0, "confirmed");
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, boughtUsd: 10 });
    expect(await parts(id)).toEqual([
      ["solana", "bought", 7],
      ["bsc", "bought", 3],
    ]);
  });

  it("a conversion is no purchase: its money waits until the asset itself is bought", async () => {
    w = await directWorld({ on: false });
    const id = put("sol", 10);
    const b = batch([10], { params: { convertFor: solToken(0) }, assetOut: stable("solana", "USDC") });
    store().db.prepare("UPDATE executions SET status = 'confirmed', actual_out = '9990000' WHERE id = ?").run(b.ids[0]!);
    creditConversion(store(), store().getExecution(b.ids[0]!)!, { simulated: false });
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, waitingUsd: 10 });
    batch([9.99]).status(0, "confirmed");
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, boughtUsd: 10 });
  });

  it("money freed when its strategy closed is not bought", async () => {
    w = await directWorld({ on: false });
    const id = put("sol", 10);
    store().consumeCredits(
      store()
        .openCredits(w.strategy.id)
        .map((c) => c.id),
      `released:${w.strategy.id}`,
    );
    expect(await parts(id)).toEqual([["solana", "closed", 10]]);
    expect(await summary(id)).toMatchObject({ boughtUsd: 0, buyingUsd: 0 });
  });

  it("a failed buy nobody can tell the end of needs the owner; money the wallet never had is not buying", async () => {
    w = await directWorld({ on: false });
    const id = put("sol", 10);
    const b = batch([10]);
    store()
      .db.prepare("UPDATE executions SET status = 'failed', txs = ? WHERE id = ?")
      .run(JSON.stringify([{ label: "swap", state: "expired", signed: { hash: "h" } }]), b.ids[0]!);
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, needsYouUsd: 10 });
    expect(await parts(id)).toEqual([["solana", "unsettled", 10]]);
    const short = put("sol", 10);
    const c = batch([10], { params: { unbackedAmount: "4000000" } });
    c.status(0, "failed");
    settleUnspent(store(), store().getExecution(c.ids[0]!)!, "x");
    expect(await summary(short)).toEqual({ ...none, takenUsd: 10, waitingUsd: 6, untracedUsd: 4 });
  });

  it("a withdrawal that took a part of a deposit leaves the rest where it is", async () => {
    w = await directWorld({ on: false });
    const id = put("sol", 10);
    queueWithdrawal(store(), w.rig.app.bus, w.sol, {
      asset: stable("solana", "USDT"),
      amount: "4000000",
      to: store().getWallet(w.spare[0]!)!.address,
      mode: "paper",
      committed: 4_000_000n,
    });
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, waitingUsd: 6 });
    batch([6]).status(0, "confirmed");
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, boughtUsd: 6 });
  });

  it("money that came back from several buys forty times over is still one short list", async () => {
    w = await directWorld({ on: false });
    const id = put("sol", 10);
    for (let round = 0; round < 40; round++) {
      const b = batch([5, 5]);
      for (const [i, e] of b.ids.entries()) {
        b.status(i, "failed");
        store().addCredit({
          strategyId: w.strategy.id,
          walletId: w.sol.id,
          depositId: null,
          asset: stable("solana", "USDT"),
          amount: "5000000",
          sourceExecutionId: e,
        });
      }
    }
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, waitingUsd: 10 });
    batch([10]).status(0, "confirmed");
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, boughtUsd: 10 });
  });

  it("money that came back thousands of times in a row is followed to its end", async () => {
    w = await directWorld({ on: false });
    const id = put("sol", 10);
    store().transaction(() => {
      for (let round = 0; round < 3_000; round++) {
        const b = batch([10]);
        b.status(0, "failed");
        store().addCredit({
          strategyId: w.strategy.id,
          walletId: w.sol.id,
          depositId: null,
          asset: stable("solana", "USDT"),
          amount: "10000000",
          sourceExecutionId: b.ids[0]!,
        });
      }
    });
    expect(await summary(id)).toEqual({ ...none, takenUsd: 10, waitingUsd: 10 });
  }, 60_000);

  it("what a withdrawal kept for its fee and didn't need is back, not withdrawn, shared by all the coin that paid", async () => {
    w = await directWorld({ on: false });
    const coin = (sol: number) => {
      const d = depositOf(w.rig.app, w.sol, "native", BigInt(sol * 1e9));
      planDeposit(store(), w.sol, d);
      store().setDepositUsd(d.id, sol);
      if (!store().hasDepositCredit(d.id, w.strategy.id))
        store().addCredit({ strategyId: w.strategy.id, walletId: w.sol.id, depositId: d.id, asset: "native", amount: d.amount });
      return d.id;
    };
    const whole = coin(2);
    const part = coin(10);
    const { id } = queueWithdrawal(store(), w.rig.app.bus, w.sol, {
      asset: stable("solana", "USDT"),
      amount: "1",
      to: store().getWallet(w.spare[0]!)!.address,
      mode: "live",
      committed: 0n,
      committedFee: 6_000_000_000n,
      feeTake: { reserve: 6_000_000_000n, short: 6_000_000_000n },
    });
    store().db.prepare("UPDATE executions SET status = 'confirmed', actual_out = '1', fee_native = '3000000000' WHERE id = ?").run(id);
    settleUnspent(store(), store().getExecution(id)!, "confirmed");
    // 6 kept for the fee, 3 paid: half of what each gave is free again.
    const [a, b] = [await summary(whole), await summary(part)];
    expect(a).toEqual({ ...none, takenUsd: 2, waitingUsd: 1 });
    expect(b).toEqual({ ...none, takenUsd: 10, waitingUsd: 8 });
  });

  it("a strategy that takes half says half; one set aside as too small is taken and nothing else; the feed says the same as the list", async () => {
    w = await directWorld({ on: false, over: { percentBps: 5_000, minDepositUsd: 3 } });
    const half = put("sol", 10);
    const dust = put("sol", 2);
    expect(await summary(half)).toEqual({ ...none, takenUsd: 5, waitingUsd: 5 });
    expect(await summary(dust)).toEqual({ ...none, takenUsd: 1 });
    const feed = (await w.rig.call<ActivityFeedPage>("GET", "/api/activity/feed?limit=50")).body.items;
    for (const d of await list()) expect(feed.find((i) => i.kind === "deposit" && i.deposit.id === d.id)).toMatchObject({ deposit: { summary: d.summary } });
  });

  it("reads the database as often for ten deposits as for one", async () => {
    w = await directWorld({ on: false });
    const { depositSummaries } = await import("../../src/engine/deposit-summary.ts");
    const reads = () => {
      const rows = store().listDeposits({ limit: 50, offset: 0 }).items;
      const real = store().db.prepare.bind(store().db);
      let n = 0;
      store().db.prepare = ((sql: string) => (n++, real(sql))) as never;
      depositSummaries(store(), rows);
      store().db.prepare = real;
      return n;
    };
    put("sol", 5);
    batch([5]);
    const one = reads();
    for (let i = 0; i < 9; i++) {
      put("sol", 5);
      batch([5]);
    }
    expect(reads()).toBe(one);
  });
});

function laneOp(state: BridgeState): string {
  const { id } = insertBridgeOp(store(), {
    adapter: "relay",
    kind: "lane",
    strategyId: w.strategy.id,
    sourceChain: "solana",
    destChain: "bsc",
    sourceWalletId: w.sol.id,
    destWalletId: w.bnb.id,
    recipient: w.bnb.address,
    sourceAsset: stable("solana", "USDT"),
    destAsset: stable("bsc", "USDT"),
    amount: "3000000",
    plan: { adapter: "relay" } as never,
    createdBy: "policy",
  });
  store().db.prepare("UPDATE bridge_ops SET state = ? WHERE id = ?").run(state, id);
  return id;
}
const approvedAgo = (id: string, sec: number) =>
  store()
    .db.prepare("UPDATE bridge_ops SET approved_at = ? WHERE id = ?")
    .run(new Date(Date.now() - sec * 1000).toISOString(), id);

describe("how long a transfer usually takes", () => {
  it("is the median of the route's arrivals: a refund is none, nor is the other direction", async () => {
    w = await directWorld();
    expect(usualTransferSec(store(), "solana", "bsc")).toBeNull();
    const credit = (id: string, walletId: string, asset: string) =>
      store().addCredit({ strategyId: w.strategy.id, walletId, depositId: null, asset, amount: "1", transferredFrom: id });
    for (const sec of [60, 90, 4_000]) {
      const id = laneOp("DELIVERED");
      approvedAgo(id, sec);
      credit(id, w.bnb.id, stable("bsc", "USDT"));
    }
    for (const sec of [1, 2, 3]) {
      const id = laneOp("DELIVERED");
      approvedAgo(id, sec);
      credit(id, w.sol.id, stable("solana", "USDT"));
    }
    const usual = usualTransferSec(store(), "solana", "bsc")!;
    expect(usual).toBeGreaterThanOrEqual(89);
    expect(usual).toBeLessThan(120);
    expect(usualTransferSec(store(), "bsc", "solana")).toBeNull();
  });

  it("comes with the list of transfers once one has arrived", async () => {
    const l = await laneWorld();
    w = { rig: l.rig } as DirectWorld; // closed by afterEach
    planDeposit(store(), l.eth, depositOf(l.rig.app, l.eth, ethUsdc(), usd(40)));
    const { prices, chains, scheduler, bus } = l.rig.app;
    await new LaneFunder({
      store: store(),
      prices,
      chains,
      scheduler,
      vault: { unlocked: true },
      bus,
      config: { allowLive: true },
      relay: new FakeRelay(),
    }).tick();
    const op = listBridgeOps(store())[0]!;
    const seen = async () => (await l.rig.call<BridgeOp[]>("GET", "/api/crosschain/bridges")).body[0];
    expect((await seen())?.usualSec).toBeUndefined();
    approvedAgo(op.id, 60);
    store().addCredit({ strategyId: l.strategy.id, walletId: l.bsc.id, depositId: null, asset: op.destAsset, amount: "1", transferredFrom: op.id });
    expect((await seen())?.usualSec).toBeGreaterThanOrEqual(59);
  });
});
