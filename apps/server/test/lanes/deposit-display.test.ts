import type { BridgePlan, DepositSplit, Strategy } from "@diversify/shared";
import { insertBridgeOp, laneBatchId } from "../../src/db/bridge-store.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { depositParts, type SplitContext } from "../../src/engine/deposit-split.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { bootLanes, deriveWallet, depositOf, makeBasket, makeStrategy, seedToken, stable, stubLaneChains, withSeed, type LaneRig } from "./rig.ts";

// Issue #60: what a new deposit became, as the panel shows it (GET /api/deposits/:id/split).

const ETH_TOKEN = `0x${"1".repeat(40)}`;
const BSC_TOKEN = `0x${"2".repeat(40)}`;
const usd = (n: number) => BigInt(Math.round(n * 1e6));

let rig: LaneRig;
beforeEach(async () => {
  rig = await bootLanes();
  seedToken(rig.app, "ethereum", ETH_TOKEN, "ETHT");
  seedToken(rig.app, "bsc", BSC_TOKEN, "BSCT");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rig.close();
});

const wallet = (id: string) => {
  const w = rig.app.store.getWallet(id);
  if (!w) throw new Error("no wallet");
  return w;
};
/** A deposit stored and credited the way the monitor does it; `credit: false` stores it only (the strategy was off). */
function deposit(walletId: string, coin: "USDC" | "USDT", amount: number, over: { simulated?: boolean } = {}) {
  const w = wallet(walletId);
  const row = depositOf(rig.app, w, stable(w.chain, coin), usd(amount), { usdValue: amount, ...over });
  planDeposit(rig.app.store, w, row);
  return row;
}
const split = async (id: string) => {
  const res = await rig.call<DepositSplit>("GET", `/api/deposits/${id}/split`);
  expect(res.status).toBe(200);
  return res.body;
};

async function lanes(over: Record<string, unknown> = {}, cash = false) {
  await withSeed(rig);
  const eth = await deriveWallet(rig, "ethereum");
  const items = cash
    ? [
        { token: ETH_TOKEN, weightBps: 5_000 },
        { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" as const },
        { token: "cash", weightBps: 1_000 },
      ]
    : [
        { token: ETH_TOKEN, weightBps: 6_000 },
        { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" as const },
      ];
  const basket = await makeBasket(rig, "ethereum", items);
  const strategy = await makeStrategy(rig, eth.id, basket.id, over);
  stubLaneChains(rig.app);
  return { strategy, eth: eth.id, bsc: strategy.lanes[1]?.walletId ?? "" };
}

describe("a deposit's split, strategy by strategy", () => {
  it("a plain strategy: the whole share waits for the next buy where it landed", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    const s = await makeStrategy(rig, eth.id, basket.id, { percentBps: 5_000, schedule: { mode: "interval", every: "day" } });
    stubLaneChains(rig.app);
    const d = deposit(eth.id, "USDC", 10);
    const [only] = (await split(d.id)).strategies;
    expect(only).toMatchObject({ strategyId: s.id, state: "credited", usd: 5 });
    expect(only?.parts).toEqual([expect.objectContaining({ chain: "ethereum", status: "scheduled", usd: 5, amount: usd(5).toString() })]);
    expect(only?.parts[0]?.nextAt).not.toBeNull();
  });

  it("a strategy with lanes: its lane's share here, the other lane's share held for it with what it waits for", async () => {
    const { eth } = await lanes();
    const d = deposit(eth, "USDC", 10);
    const [s] = (await split(d.id)).strategies;
    expect(s?.usd).toBe(10);
    expect(s?.parts.map((p) => [p.chain, p.status, p.usd])).toEqual([
      ["ethereum", "scheduled", 6],
      ["bsc", "held", 4],
    ]);
    expect(s?.parts[1]?.reason).toBeTruthy();
  });

  it("a deposit on another lane's chain: that lane keeps its share, the strategy's own chain's share is held for it", async () => {
    const { bsc } = await lanes();
    const d = deposit(bsc, "USDT", 10);
    const [s] = (await split(d.id)).strategies;
    expect(s?.parts.map((p) => [p.chain, p.status, p.usd])).toEqual([
      ["bsc", "scheduled", 4],
      ["ethereum", "held", 6],
    ]);
  });

  it("the basket's stablecoin share is kept as cash where the money landed, apart from the lane's buy", async () => {
    const { eth } = await lanes({}, true);
    const d = deposit(eth, "USDC", 10);
    const [s] = (await split(d.id)).strategies;
    expect(s?.parts.map((p) => [p.chain, p.status, p.usd])).toEqual([
      ["ethereum", "scheduled", 5],
      ["ethereum", "cash", 1],
      ["bsc", "held", 4],
    ]);
  });

  it("a deposit below minDepositUsd: every part is set aside, before and after the scheduler looks, with the minimum", async () => {
    const { strategy, eth } = await lanes({ minDepositUsd: 5 });
    const d = deposit(eth, "USDC", 2);
    const before = (await split(d.id)).strategies[0];
    expect(before?.minDepositUsd).toBe(5);
    expect(before?.parts.map((p) => [p.chain, p.status])).toEqual([
      ["ethereum", "ignored"],
      ["bsc", "ignored"],
    ]);
    rig.app.store.ignoreDepositCredits(d.id, strategy.id);
    expect((await split(d.id)).strategies[0]?.parts.map((p) => p.status)).toEqual(["ignored", "ignored"]);
  });

  it("a deposit while the strategy is paused: nothing credited, picked up when it is turned on; a test deposit never is", async () => {
    const { strategy, eth } = await lanes({ enabled: false });
    const real = deposit(eth, "USDC", 10);
    expect(rig.app.store.depositCredits(real.id)).toEqual([]);
    expect((await split(real.id)).strategies).toEqual([
      expect.objectContaining({ strategyId: strategy.id, state: "paused", usd: 10, parts: [], pickup: true }),
    ]);
    const test = deposit(eth, "USDC", 10, { simulated: true });
    expect((await split(test.id)).strategies[0]).toMatchObject({ state: "paused", pickup: false });
  });

  it("a strategy paused after it took its share gives no next buy time: it buys nothing while off", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    const s = await makeStrategy(rig, eth.id, basket.id, { schedule: { mode: "interval", every: "day" } });
    stubLaneChains(rig.app);
    const d = deposit(eth.id, "USDC", 10);
    expect((await split(d.id)).strategies[0]?.parts[0]?.nextAt).not.toBeNull();
    rig.app.store.db.prepare("UPDATE strategies SET enabled = 0 WHERE id = ?").run(s.id);
    expect((await split(d.id)).strategies[0]?.parts[0]).toMatchObject({ status: "scheduled", nextAt: null });
  });

  it("leaves out a strategy created after the deposit came: it was never that deposit's", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    stubLaneChains(rig.app);
    const d = depositOf(rig.app, wallet(eth.id), stable("ethereum", "USDC"), usd(10), { usdValue: 10 });
    rig.app.store.db.prepare("UPDATE deposits SET detected_at = ? WHERE id = ?").run(new Date(Date.now() - 3_600_000).toISOString(), d.id);
    await makeStrategy(rig, eth.id, basket.id, { enabled: false });
    expect((await split(d.id)).strategies).toEqual([]);
  });

  it("leaves out a paused strategy that would not take the coin, and answers 404 for an unknown deposit", async () => {
    const { eth } = await lanes({ enabled: false, triggerAssets: [stable("ethereum", "USDT")] });
    const d = deposit(eth, "USDC", 10);
    expect((await split(d.id)).strategies).toEqual([]);
    expect((await rig.call("GET", "/api/deposits/nope/split")).status).toBe(404);
  });

  it("a bought share says so", async () => {
    const { strategy, eth } = await lanes();
    const d = deposit(eth, "USDC", 10);
    const local = rig.app.store.openCredits(strategy.id).filter((c) => c.reservedForLane === null);
    rig.app.store.consumeCredits(
      local.map((c) => c.id),
      "batch_1",
    );
    expect((await split(d.id)).strategies[0]?.parts.map((p) => [p.chain, p.status])).toEqual([
      ["ethereum", "bought"],
      ["bsc", "held"],
    ]);
  });
});

describe("the pot by chain", () => {
  it("shows the cash kept on a lane and the money moving to a lane, which no longer vanishes from the strategy's books", async () => {
    const { strategy, eth, bsc } = await lanes({}, true);
    const d = deposit(eth, "USDC", 10);
    const view = async () => (await rig.call<Strategy>("GET", `/api/strategies/${strategy.id}`)).body.state.lanes;
    expect((await view()).map((l) => [l.chain, l.potUsd, l.cashUsd, l.inTransitUsd])).toEqual([
      ["ethereum", 5, 1, 0],
      ["bsc", 0, 0, 0],
    ]);

    // The funder takes the money owed to BNB Smart Chain into a transfer: it is in transit until it is delivered.
    const owed = rig.app.store.openCredits(strategy.id).filter((c) => c.reservedForLane === "bsc");
    const op = insertBridgeOp(rig.app.store, {
      kind: "lane",
      strategyId: strategy.id,
      adapter: "relay",
      sourceChain: "ethereum",
      destChain: "bsc",
      sourceWalletId: eth,
      destWalletId: bsc,
      recipient: wallet(bsc).address,
      sourceAsset: stable("ethereum", "USDC"),
      destAsset: stable("bsc", "USDT"),
      amount: usd(4).toString(),
      plan: { adapter: "relay" } as unknown as BridgePlan,
      createdBy: "policy",
    });
    rig.app.store.db.prepare("UPDATE bridge_ops SET state = 'BRIDGE_PENDING' WHERE id = ?").run(op.id);
    rig.app.store.consumeCredits(
      owed.map((c) => c.id),
      laneBatchId(op.id),
    );
    expect((await view())[1]).toMatchObject({ chain: "bsc", owed: [], inTransitUsd: 4 });
    expect((await split(d.id)).strategies[0]?.parts.map((p) => [p.chain, p.status, p.usd])).toEqual([
      ["ethereum", "scheduled", 5],
      ["ethereum", "cash", 1],
      ["bsc", "in_transit", 4],
    ]);

    // Stopped for the owner: not moving, so not in transit.
    rig.app.store.db.prepare("UPDATE bridge_ops SET state = 'RECOVERY_REQUIRED' WHERE id = ?").run(op.id);
    expect((await view())[1]?.inTransitUsd).toBe(0);
    expect((await split(d.id)).strategies[0]?.parts[2]?.status).toBe("stopped");

    // Refunded: credited back to the source wallet, then DELIVERED on the next tick like an arrival. Still a refund.
    const refund = { strategyId: strategy.id, depositId: null, asset: stable("ethereum", "USDC"), amount: usd(4).toString(), simulated: false };
    rig.app.store.addCredit({ ...refund, walletId: eth, reservedForLane: "bsc", transferredFrom: op.id });
    rig.app.store.db.prepare("UPDATE bridge_ops SET state = 'DELIVERED' WHERE id = ?").run(op.id);
    expect((await view())[1]?.inTransitUsd).toBe(0);
    expect((await split(d.id)).strategies[0]?.parts[2]?.status).toBe("refunded");

    // Filled: credited to the destination wallet.
    rig.app.store.db.prepare("DELETE FROM credits WHERE transferred_from = ?").run(op.id);
    rig.app.store.addCredit({ ...refund, walletId: bsc, asset: stable("bsc", "USDT"), transferredFrom: op.id });
    expect((await split(d.id)).strategies[0]?.parts[2]?.status).toBe("arrived");
  });
});

describe("depositParts", () => {
  const ctx = (over: Partial<SplitContext> = {}): SplitContext => ({
    chain: "ethereum",
    amount: 10_000_000n,
    usd: 10,
    dust: false,
    transfer: () => null,
    returned: () => ({ returned: 0n, spent: 1n }),
    heldReason: () => "Waits for $13.06",
    scheduled: { reason: "pot $6.00 is under the $25 batch", nextAt: null },
    ...over,
  });

  it("a held share moving is in transit; credited on its lane it arrived, credited back where it left it was refunded", () => {
    const parts = (state: string, landed: "dest" | "source" | null = null) =>
      depositParts([{ amount: "4000000", reservedForLane: "bsc", batchId: "lane:op1" }], ctx({ transfer: () => ({ state: state as never, landed }) }));
    expect(parts("BRIDGE_PENDING")).toEqual([{ chain: "bsc", amount: "4000000", usd: 4, status: "in_transit", reason: null, nextAt: null }]);
    expect(parts("SOURCE_SUBMITTED")[0]?.status).toBe("in_transit");
    // Both an arrival and a refund pass SETTLED and end DELIVERED: the credit the transfer made says which it was.
    expect(parts("SETTLED", "dest")[0]?.status).toBe("arrived");
    expect(parts("DELIVERED", "dest")[0]?.status).toBe("arrived");
    expect(parts("SETTLED", "source")[0]?.status).toBe("refunded");
    expect(parts("DELIVERED", "source")[0]?.status).toBe("refunded");
  });

  it("a transfer not sent yet keeps the share held; one stopped for the owner says so, not in transit", () => {
    const parts = (state: string) =>
      depositParts([{ amount: "4000000", reservedForLane: "bsc", batchId: "lane:op1" }], ctx({ transfer: () => ({ state: state as never, landed: null }) }));
    for (const state of ["PLANNED", "APPROVED"]) expect(parts(state)[0]).toMatchObject({ status: "held", reason: "A transfer is planned; nothing sent yet" });
    for (const state of ["RECOVERY_REQUIRED", "REQUOTE_REQUIRED"]) expect(parts(state)[0]?.status).toBe("stopped");
  });

  it("a buy that didn't go through gives its share back to the pot: that part is returned, not bought", () => {
    const parts = depositParts(
      [{ amount: "6000000", reservedForLane: null, batchId: "batch_1" }],
      ctx({ returned: (id) => (id === "batch_1" ? { returned: 2_000_000n, spent: 6_000_000n } : { returned: 0n, spent: 1n }) }),
    );
    expect(parts.map((p) => [p.chain, p.status, p.amount, p.usd])).toEqual([
      ["ethereum", "bought", "4000000", 4],
      ["ethereum", "returned", "2000000", 2],
    ]);
    const all = depositParts([{ amount: "6000000", reservedForLane: null, batchId: "batch_1" }], ctx({ returned: () => ({ returned: 9n, spent: 6n }) }));
    expect(all.map((p) => p.status)).toEqual(["returned"]);
  });

  it("merges parts of one chain and status, orders them, carries each one's reason and prices them in proportion", () => {
    const parts = depositParts(
      [
        { amount: "1000000", reservedForLane: "bsc", batchId: null },
        { amount: "3000000", reservedForLane: null, batchId: null },
        { amount: "3000000", reservedForLane: "released:solana", batchId: null },
        { amount: "1000000", reservedForLane: "bsc", batchId: null },
        { amount: "2000000", reservedForLane: "cash", batchId: "batch_keep" },
      ],
      ctx(),
    );
    expect(parts.map((p) => [p.chain, p.status, p.usd, p.reason])).toEqual([
      ["ethereum", "scheduled", 6, "pot $6.00 is under the $25 batch"],
      ["ethereum", "cash", 2, null],
      ["bsc", "held", 2, "Waits for $13.06"],
    ]);
  });

  it("an unpriced deposit has parts without USD; a closed strategy's moved credits say closed", () => {
    expect(depositParts([{ amount: "5", reservedForLane: null, batchId: "transfer:s2" }], ctx({ usd: null }))).toEqual([
      { chain: "ethereum", amount: "5", usd: null, status: "closed", reason: null, nextAt: null },
    ]);
  });
});
