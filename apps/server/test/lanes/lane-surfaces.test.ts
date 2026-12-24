import { diffBasket, type Strategy, type StrategyReadiness } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analytics } from "../../src/api/routes-strategies.ts";
import { walletResiduals } from "../../src/engine/residuals.ts";
import { returnRemovedLegs } from "../../src/engine/basket-edit.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { reconcile } from "../../src/engine/reconcile.ts";
import { bootLanes, deriveWallet, depositOf, makeBasket, makeStrategy, seedToken, stable, stubLaneChains, withSeed, type LaneRig } from "./rig.ts";

const ETH_TOKEN = `0x${"1".repeat(40)}`;
const BSC_TOKEN = `0x${"2".repeat(40)}`;
const usd = (n: number) => BigInt(Math.round(n * 1e6));

let rig: LaneRig;
let strategy: Strategy;
let ethWalletId: string;
let bscWalletId: string;
let basketId: string;

async function setup(over: Record<string, unknown> = {}) {
  await withSeed(rig);
  const eth = await deriveWallet(rig, "ethereum");
  const basket = await makeBasket(rig, "ethereum", [
    { token: ETH_TOKEN, weightBps: 6_000 },
    { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
  ]);
  strategy = await makeStrategy(rig, eth.id, basket.id, over);
  ethWalletId = eth.id;
  bscWalletId = strategy.lanes[1]?.walletId ?? "";
  basketId = basket.id;
  stubLaneChains(rig.app);
}
const wallet = (id: string) => {
  const w = rig.app.store.getWallet(id);
  if (!w) throw new Error("no wallet");
  return w;
};
const deposit = (walletId: string, chain: "ethereum" | "bsc", coin: "USDC" | "USDT", amount: number) =>
  planDeposit(rig.app.store, wallet(walletId), depositOf(rig.app, wallet(walletId), stable(chain, coin), usd(amount)));
const view = async () => (await rig.call<Strategy>("GET", `/api/strategies/${strategy.id}`)).body;

beforeEach(async () => {
  rig = await bootLanes();
  seedToken(rig.app, "ethereum", ETH_TOKEN, "ETHT");
  seedToken(rig.app, "bsc", BSC_TOKEN, "BSCT");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rig.close();
});

describe("the strategy as the API shows it", () => {
  it("lists its wallets, prices each part of the pot on its own chain, and says what each lane holds and is owed", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    const s = await view();
    expect(s.lanes.map((l) => [l.chain, l.walletId])).toEqual([
      ["ethereum", ethWalletId],
      ["bsc", bscWalletId],
    ]);
    // 6 spendable and 4 owed to BNB Smart Chain, all of it on the Ethereum wallet and priced there.
    expect(s.state.pot).toMatchObject([{ asset: stable("ethereum", "USDC"), chain: "ethereum", amount: usd(10).toString(), usdValue: 10 }]);
    expect(s.state.potUsd).toBe(10);
    const [home, bsc] = s.state.lanes;
    expect(home).toMatchObject({ chain: "ethereum", potUsd: 6, owed: [] });
    expect(bsc?.potUsd).toBe(0);
    expect(bsc?.owed).toHaveLength(1);
    expect(bsc?.owed[0]).toMatchObject({ from: { chain: "ethereum", coin: "USDC" }, toChain: "bsc", usd: 4 });
    expect(bsc?.owed[0]?.reason.length).toBeGreaterThan(0);
  });

  it("gives money owed within the fee limit the smallest amount that moves, never null: null is only 'no route ever moves it'", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 40); // $16 owed to BNB Smart Chain: past the minimum
    deposit(ethWalletId, "ethereum", "USDC", 2); // and $0.80 more, which only grows it
    // With live trading off it says that instead: real money never moves on paper (ADR 0005).
    expect((await view()).state.lanes[1]?.owed[0]?.wait?.code).toBe("paper");
    rig.app.store.updateSettings({ tradingMode: "live" });
    const ready = (await view()).state.lanes[1]?.owed[0];
    expect(ready?.usd).toBeCloseTo(16.8);
    expect(ready?.minTransferUsd).not.toBeNull();
    expect(ready?.minTransferUsd).toBeGreaterThan(0);
    expect(ready?.minTransferUsd).toBeLessThanOrEqual(ready?.usd ?? 0);
    expect(ready?.reason).toMatch(/turned on|next round/);

    // Below the minimum it waits for exactly that amount.
    const smaller = rig.app.store.openCredits(strategy.id).map((c) => c.id);
    rig.app.store.consumeCredits(smaller, "spent");
    deposit(ethWalletId, "ethereum", "USDC", 10); // $4 owed
    const waits = (await view()).state.lanes[1]?.owed[0];
    expect(waits?.minTransferUsd).toBeGreaterThan(waits?.usd ?? Infinity);
    expect(waits?.minTransferUsd).toBeCloseTo(ready?.minTransferUsd ?? 0, 2);

    // A limit under every route's own share (about 1 bp at the least): no amount ever moves it.
    rig.app.store.updateSettings({ crossChain: { ...rig.app.store.getSettings().crossChain, maxBridgeFeePct: 0.005 } });
    expect((await view()).state.lanes[1]?.owed[0]?.minTransferUsd).toBeNull();
  });

  it("is the same as before for a strategy on one chain: no lanes, no chain on the pot", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    const single = await makeStrategy(rig, eth.id, basket.id);
    expect(single.lanes).toEqual([]);
    expect(single.state.lanes).toEqual([]);
  });
});

describe("money that landed here for another lane", () => {
  it("is never a residual: the wallet's balance is claimed by it, whoever it is owed to", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    const residuals = await walletResiduals(rig.app, wallet(ethWalletId)).catch((err: unknown) => {
      throw err;
    });
    const row = residuals.assets.find((a) => a.asset === stable("ethereum", "USDC"));
    // The fake wallet holds far more than the pot; what matters is that all 10 are claimed, the owed 4 included.
    expect(row?.claimedByPots).toBe(usd(10).toString());
    expect(row?.strategies).toMatchObject([{ strategyId: strategy.id, amount: usd(10).toString() }]);
  });

  it("is on the books of the wallet it is on, per chain: the Ethereum wallet claims Ethereum's USDC, the BNB wallet its USDT", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 5);
    const report = await reconcile(rig.app.store, rig.app.chains);
    expect(report.strategies[0]?.balanced).toBe(true);
    const claims = report.wallets.map((w) => [w.walletId === ethWalletId ? "eth" : "bsc", w.chain, w.asset, w.claimed, w.shortfall]);
    expect(claims.sort()).toEqual(
      [
        ["bsc", "bsc", stable("bsc", "USDT"), usd(5).toString(), "0"],
        ["eth", "ethereum", stable("ethereum", "USDC"), usd(10).toString(), "0"],
      ].sort(),
    );
  });
});

describe("closing a strategy with lanes", () => {
  it("releases the pot of every wallet, owed money included, and refuses every other way out", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 10);
    const preview = (
      await rig.call<{ pot: { asset: string; symbol: string | null; amount: string }[]; transferTargets: unknown[] }>(
        "GET",
        `/api/strategies/${strategy.id}/close-preview`,
      )
    ).body;
    expect(preview.pot.map((p) => p.amount).sort()).toEqual([usd(10).toString(), usd(10).toString()]);
    expect(preview.transferTargets).toEqual([]);

    for (const pot of [
      { action: "return_primary" },
      { action: "final_investment" },
      { action: "send", to: `0x${"9".repeat(40)}` },
      { action: "transfer", strategyId: "other" },
    ]) {
      const refused = await rig.call<{ error: string }>("POST", `/api/strategies/${strategy.id}/close`, { pot, confirm: "CLOSE STRATEGY" });
      expect(refused.status, JSON.stringify(refused.body)).toBe(409);
      expect(refused.body.error).toBe("lanes_release_only");
    }
    // Refused before anything was done: the last batch of a final investment was not planned either.
    expect(rig.app.store.listExecutions({ strategyId: strategy.id, limit: 10, offset: 0 }).total).toBe(0);
    expect(rig.app.store.getStrategy(strategy.id)?.lifecycle).not.toBe("archived");

    const closed = await rig.call("POST", `/api/strategies/${strategy.id}/close`, { pot: { action: "release" }, confirm: "CLOSE STRATEGY" });
    expect(closed.status).toBe(200);
    // Nothing is left in any pot, and nothing moved on chain: the money simply isn't set aside any more.
    expect(rig.app.store.openCredits(strategy.id)).toEqual([]);
    expect(rig.app.store.getStrategy(strategy.id)?.lifecycle).toBe("archived");
    // The wallets stay: owed money was on them.
    expect(rig.app.store.getWallet(bscWalletId)).not.toBeNull();
  });
});

describe("what a basket edit does to buys on each chain", () => {
  it("cancels an unsigned buy of a token that left its own chain's list, and not the other chain's buy of the same address", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 10);
    await rig.app.scheduler.run(rig.app.store.getStrategy(strategy.id)!, "owner");
    const pending = () => rig.app.store.listExecutions({ strategyId: strategy.id, limit: 20, offset: 0 }).items;
    expect(pending().map((e) => e.status)).toEqual(["pending", "pending"]);
    // The BNB lane's token is replaced by another; the Ethereum lane's token stays.
    const other = `0x${"3".repeat(40)}`;
    seedToken(rig.app, "bsc", other, "OTHR");
    rig.app.store.saveBasket(basketId, {
      name: "Mix",
      chain: "ethereum",
      description: "",
      sector: "",
      items: [
        { token: ETH_TOKEN, weightBps: 6_000 },
        { token: other, weightBps: 4_000, chain: "bsc" },
      ],
    });
    const cancelled = returnRemovedLegs(rig.app.store, rig.app.bus, rig.app.store.getStrategy(strategy.id)!);
    expect(cancelled.map((e) => [e.chain, e.assetOut])).toEqual([["bsc", BSC_TOKEN]]);
    expect(rig.app.store.spendableCredits(strategy.id, bscWalletId).map((c) => c.amount)).toEqual([usd(4).toString()]);
  });
});

describe("the statistics of a strategy across chains", () => {
  it("keep a token's position per chain: the same address on two chains is two holdings, each with its own token", async () => {
    await setup();
    const buy = (chain: "ethereum" | "bsc", token: string, usdValue: number) => {
      const e = rig.app.store.insertExecution({
        chain,
        walletId: chain === "ethereum" ? ethWalletId : bscWalletId,
        depositId: null,
        strategyId: strategy.id,
        parentId: null,
        batchId: null,
        toAddress: null,
        kind: "auto_buy",
        mode: "paper",
        status: "confirmed",
        assetIn: stable(chain, "USDC"),
        assetOut: token,
        amountIn: "1",
        params: {},
      } as never);
      if (!e) throw new Error("not inserted");
      rig.app.store.updateExecution(e.id, { actualOut: "1000000000000000000", usdValue });
    };
    buy("ethereum", ETH_TOKEN, 6);
    buy("bsc", BSC_TOKEN, 4);
    buy("bsc", ETH_TOKEN, 1);
    const report = await analytics(rig.app, "all", true);
    const mine = report.strategies.find((s) => s.strategyId === strategy.id);
    expect(mine?.buys).toBe(3);
    const rows = (mine?.holdings ?? []).map((h) => [h.symbol, h.investedUsd, h.targetWeightBps, h.inBasket]);
    expect(rows).toContainEqual(["ETHT", 6, 6_000, true]);
    expect(rows).toContainEqual(["BSCT", 4, 4_000, true]);
    // The Ethereum token's address bought on BNB Smart Chain is a token the catalog doesn't know there, not in the basket there.
    expect(rows).toContainEqual([null, 1, 0, false]);
  });
});

describe("the diff of a basket across chains", () => {
  it("is keyed by chain and address, and names a chain only where it isn't the basket's", () => {
    const a = `0x${"a".repeat(40)}`;
    const before = [
      { token: a, weightBps: 5_000 },
      { token: a, weightBps: 5_000, chain: "bsc" as const },
    ];
    const after = [
      { token: a, weightBps: 5_000 },
      { token: a, weightBps: 3_000, chain: "bsc" as const },
      { token: `0x${"b".repeat(40)}`, weightBps: 2_000, chain: "solana" as const },
    ];
    expect(diffBasket("ethereum", before, after)).toEqual({
      added: [{ token: `0x${"b".repeat(40)}`, weightBps: 2_000, chain: "solana" }],
      removed: [],
      reweighted: [{ token: a, fromBps: 5_000, toBps: 3_000, chain: "bsc" }],
    });
    // On one chain it reads as it always did.
    expect(diffBasket("ethereum", [{ token: a, weightBps: 10_000 }], [{ token: a, weightBps: 6_000 }])).toEqual({
      added: [],
      removed: [],
      reweighted: [{ token: a, fromBps: 10_000, toBps: 6_000 }],
    });
  });

  it("is what the basket's history records when an item changes chain", async () => {
    await setup();
    const edit = {
      name: "Mix",
      chain: "ethereum",
      items: [
        { token: ETH_TOKEN, weightBps: 7_000 },
        { token: BSC_TOKEN, weightBps: 3_000, chain: "bsc" },
      ],
    };
    expect((await rig.call("PUT", `/api/baskets/${basketId}`, edit)).status).toBe(200);
    const changes = (await rig.call<{ before: unknown[]; after: { chain?: string }[] }[]>("GET", `/api/strategies/${strategy.id}/basket-changes`)).body;
    expect(changes).toHaveLength(1);
    expect(changes[0]?.after.map((i) => i.chain)).toEqual([undefined, "bsc"]);
  });
});

describe("what the readiness of a strategy with lanes shows", () => {
  it("lists the tokens of every lane with the weights of the basket, the money of every lane, and a deposit that makes every lane buy", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 10);
    const ready = (await rig.call<StrategyReadiness>("GET", `/api/strategies/${strategy.id}/readiness`)).body;
    expect(ready.assets.map((a) => [a.token, a.weightBps, a.state])).toEqual([
      [ETH_TOKEN, 6_000, "ready"],
      [BSC_TOKEN, 4_000, "ready"],
    ]);
    // What each lane can spend, on its own chain's coin: the owed parts are not in any lane's funds.
    expect(Object.fromEntries(ready.funds.map((f) => [f.asset, f.available]))).toEqual({
      [stable("ethereum", "USDC")]: usd(6).toString(),
      [stable("bsc", "USDT")]: usd(4).toString(),
    });
    expect(ready.potReason).toBeNull();
  });
});

describe("a basket across chains on the API", () => {
  it("isn't assessed in one go: one assessment covers one chain", async () => {
    await setup();
    const res = await rig.call<{ error: string }>("POST", `/api/baskets/${basketId}/tradability`, { amountUsd: 100 });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("multi_chain_basket");
  });
});
