import { createHash } from "node:crypto";
import { NO_KEY_BOUNDS, type Strategy } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Store, StrategyRow } from "../../src/db/store.ts";
import { insertKey } from "../../src/engine/key-bounds.ts";
import { keyBuyLimit } from "../../src/engine/key-buys.ts";
import { laneKey, laneView, laneViews } from "../../src/engine/lanes.ts";
import { readOwed, writeOwed, oweReturned } from "../../src/engine/owed.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { reconcileStrategy } from "../../src/engine/reconcile.ts";
import { allocationFingerprint, configFingerprint, replanStrategy } from "../../src/engine/replan.ts";
import {
  bootLanes,
  deriveWallet,
  depositOf,
  makeBasket,
  makeStrategy,
  seedToken,
  stable,
  stubLaneChains,
  stubLaneQuotes,
  withSeed,
  type LaneRig,
} from "./rig.ts";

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

const row = (): StrategyRow => {
  const s = rig.app.store.getStrategy(strategy.id);
  if (!s) throw new Error("no strategy");
  return s;
};
const wallet = (id: string) => {
  const w = rig.app.store.getWallet(id);
  if (!w) throw new Error("no wallet");
  return w;
};
const deposit = (walletId: string, chain: "ethereum" | "bsc", coin: "USDC" | "USDT", amount: number) =>
  planDeposit(rig.app.store, wallet(walletId), depositOf(rig.app, wallet(walletId), stable(chain, coin), usd(amount)));
const executions = () => rig.app.store.listExecutions({ strategyId: strategy.id, limit: 50, offset: 0 }).items;

beforeEach(async () => {
  rig = await bootLanes();
  seedToken(rig.app, "ethereum", ETH_TOKEN, "ETHT");
  seedToken(rig.app, "bsc", BSC_TOKEN, "BSCT");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await rig.close();
});

describe("the scheduler on a strategy with lanes", () => {
  it("never spends money owed to another lane: the lane the deposit landed on buys only its own share", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    const created = await rig.app.scheduler.run(row(), "owner");
    expect(created).toHaveLength(1);
    const [buy] = executions();
    expect(buy).toMatchObject({
      chain: "ethereum",
      walletId: ethWalletId,
      assetIn: stable("ethereum", "USDC"),
      assetOut: ETH_TOKEN,
      amountIn: usd(6).toString(),
    });
    // The 4 owed to BNB Smart Chain is still there, open, untouched.
    const open = rig.app.store.openCredits(strategy.id);
    expect(open.map((c) => [c.amount, c.reservedForLane])).toEqual([[usd(4).toString(), "bsc"]]);
  });

  it("buys on every lane with that lane's own wallet and its own chain's tokens", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 10);
    expect(await rig.app.scheduler.run(row(), "owner")).toHaveLength(2);
    const byChain = Object.fromEntries(executions().map((e) => [e.chain, e]));
    expect(byChain.ethereum).toMatchObject({ walletId: ethWalletId, assetOut: ETH_TOKEN, amountIn: usd(6).toString(), strategyId: strategy.id });
    expect(byChain.bsc).toMatchObject({
      walletId: bscWalletId,
      assetOut: BSC_TOKEN,
      assetIn: stable("bsc", "USDT"),
      amountIn: usd(4).toString(),
      strategyId: strategy.id,
    });
    // What each lane's pot could not spend is what is owed to the other lane.
    expect(rig.app.store.openCredits(strategy.id).map((c) => [c.walletId === ethWalletId ? "eth" : "bsc", c.reservedForLane])).toEqual([
      ["eth", "bsc"],
      ["bsc", "ethereum"],
    ]);
    // Batches are the strategy's: one per lane, both with the strategy's id.
    const batches = rig.app.store.db.prepare("SELECT strategy_id, json_extract(plan, '$.lane') lane FROM batches ORDER BY created_at").all();
    expect(batches).toEqual([
      { strategy_id: strategy.id, lane: null },
      { strategy_id: strategy.id, lane: "bsc" },
    ]);
  });

  it("a run an API key starts is held to its limit over all lanes together: queued whole, or not at all", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 10);
    vi.spyOn(rig.app.prices, "limitValueUsd").mockImplementation(async (_chain, _asset, amount) => Number(amount) / 1e6);
    // Six decimals on both chains, as in the deposits above.
    vi.spyOn(rig.app.catalog, "decimals").mockResolvedValue(6);
    const key = { keyId: "k1", mode: "paper" as const };
    insertKey(rig.app.store, { id: "k1", name: "agent", scope: "admin", hash: "h", createdAt: new Date().toISOString(), bounds: NO_KEY_BOUNDS, remote: false });
    const before = rig.app.store.openCredits(strategy.id);
    // Room for the first lane, not for both.
    rig.app.store.updateSettings({ keyBuys: { dailyUsd: 6 } });
    await expect(rig.app.scheduler.run(row(), "agent", key)).rejects.toMatchObject({ code: "buy_limit" });
    expect(executions()).toEqual([]);
    expect(rig.app.store.openCredits(strategy.id)).toEqual(before);
    rig.app.store.updateSettings({ keyBuys: { dailyUsd: 10 } });
    expect(await rig.app.scheduler.run(row(), "agent", key)).toHaveLength(2);
    expect(keyBuyLimit(rig.app.store, "paper").usedUsd).toBeCloseTo(10, 6);
  });

  it("plans a lane from its own tokens, weights back to 100%, whichever lane the question is asked of", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 10);
    const home = await rig.app.scheduler.preview(row());
    expect(typeof home).not.toBe("string");
    if (typeof home === "string") return;
    // Asked of the strategy itself, the answer is its own chain's lane.
    expect(home.legs.map((l) => [l.token, l.shareBps])).toEqual([[ETH_TOKEN, 10_000]]);
    expect(home.totalUsd).toBeCloseTo(6);
    const bsc = laneViews(rig.app.store, row())[1];
    const other = await rig.app.scheduler.preview(bsc!);
    if (typeof other === "string") throw new Error(other);
    expect(other.legs.map((l) => [l.token, l.shareBps])).toEqual([[BSC_TOKEN, 10_000]]);
    expect(other.totalUsd).toBeCloseTo(4);
  });

  it("says which lane waits, and forgets it when the strategy is switched off", async () => {
    await setup();
    rig.app.store.updateWallet(bscWalletId, { enabled: false });
    deposit(bscWalletId, "bsc", "USDC", 10);
    await rig.app.scheduler.run(row(), "owner");
    expect(rig.app.scheduler.state(row()).waitingReason).toBe("BNB Smart Chain: Wallet is disabled");
    expect(rig.app.scheduler.state(laneViews(rig.app.store, row())[1]!).waitingReason).toBe("Wallet is disabled");
    expect(rig.app.scheduler.state(laneViews(rig.app.store, row())[0]!).waitingReason).toBeNull();
    rig.app.scheduler.forget(strategy.id);
    expect(rig.app.scheduler.state(row()).waitingReason).toBeNull();
  });

  it("runs an interval schedule per lane: the lane that bought first doesn't hold the other back", async () => {
    await setup({ schedule: { mode: "interval", every: "hour", atUtc: "00:00" } });
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDC", 10);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.now() + 2 * 3_600_000));
    expect(await rig.app.scheduler.run(row(), false)).toHaveLength(2);
    // Nothing more is due in the same hour, in either lane.
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDC", 10);
    expect(await rig.app.scheduler.run(row(), false)).toHaveLength(0);
  });

  it("holds what each lane has bought apart: a token's address means a token on its chain", async () => {
    await setup();
    const exec = (chain: "ethereum" | "bsc", token: string, usdValue: number) => {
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
    exec("ethereum", ETH_TOKEN, 6);
    exec("bsc", BSC_TOKEN, 4);
    // The same address bought on both chains is two holdings.
    exec("bsc", ETH_TOKEN, 1);
    expect([...rig.app.store.acquiredByToken(strategy.id, "ethereum").keys()]).toEqual([ETH_TOKEN]);
    expect([...rig.app.store.acquiredByToken(strategy.id, "bsc").keys()].sort()).toEqual([BSC_TOKEN, ETH_TOKEN].sort());
    expect(rig.app.store.acquiredByToken(strategy.id).get(ETH_TOKEN)?.investedUsd).toBe(7);
    const [home, remote] = laneViews(rig.app.store, row());
    // The stablecoin share is kept where a deposit lands, not by a lane: only the strategy as a whole holds cash.
    expect([...(await rig.app.scheduler.holdingsUsd(home!)).keys()].sort()).toEqual([ETH_TOKEN]);
    expect([...(await rig.app.scheduler.holdingsUsd(remote!)).keys()].sort()).toEqual([BSC_TOKEN, ETH_TOKEN].sort());
    expect([...(await rig.app.scheduler.holdingsUsd(row())).keys()].sort()).toEqual(["cash", BSC_TOKEN, ETH_TOKEN].sort());
  });
});

describe("the configuration of a strategy with lanes", () => {
  it("is one fingerprint whichever lane reads it, so a lane's plan is committed against its own lane", async () => {
    await setup({ dex: "auto" });
    const s = row();
    const views = laneViews(rig.app.store, s);
    expect(views.map((v) => v.chain)).toEqual(["ethereum", "bsc"]);
    expect(views[1]).toMatchObject({ walletId: bscWalletId, lane: "bsc", dex: "auto", destination: { mode: "hold" } });
    const fingerprints = new Set(views.map((v) => configFingerprint(rig.app.store, v)));
    expect([...fingerprints]).toEqual([configFingerprint(rig.app.store, s)]);
    expect(new Set(views.map((v) => allocationFingerprint(rig.app.store, v)))).toEqual(new Set([allocationFingerprint(rig.app.store, s)]));
  });

  it("is the primary's DEX and wallet in every lane, even when the lane buys on 'auto'", async () => {
    await setup();
    rig.app.store.db.prepare("UPDATE strategies SET config = json_set(config, '$.dex', 'uniswap_v3') WHERE id = ?").run(strategy.id);
    const s = row();
    expect(s.dex).toBe("uniswap_v3");
    const remote = laneView(s, { chain: "bsc", walletId: bscWalletId });
    expect(remote.dex).toBe("auto");
    expect(configFingerprint(rig.app.store, remote)).toBe(configFingerprint(rig.app.store, s));
  });

  it("changes in every lane at once when any chain's token or weight is edited", async () => {
    await setup();
    const before = configFingerprint(rig.app.store, row());
    const edit = {
      name: "Mix",
      chain: "ethereum",
      items: [
        { token: ETH_TOKEN, weightBps: 5_000 },
        { token: BSC_TOKEN, weightBps: 5_000, chain: "bsc" },
      ],
    };
    expect((await rig.call("PUT", `/api/baskets/${basketId}`, edit)).status).toBe(200);
    const after = laneViews(rig.app.store, row()).map((v) => configFingerprint(rig.app.store, v));
    expect(after[0]).not.toBe(before);
    expect(new Set(after).size).toBe(1);
  });

  it("is read from a stored basket without chains exactly as before lanes", () => {
    // A strategy on one chain, its basket items stored as they always were: the fingerprint of plans already made must still match.
    const items = [
      { token: "0xaaaa", weightBps: 7_000 },
      { token: "0xbbbb", weightBps: 3_000, alternatives: ["0xcccc"] },
    ];
    const store = { getBasket: () => ({ items }) } as unknown as Store;
    const s = {
      id: "s",
      allocation: { mode: "basket", basketId: "b" },
      maxAssetsPerBuy: 1,
      executionMode: "instant",
      catchUpBps: 10_000,
      unavailableFunds: "keep",
      stockRules: { tradingHours: "market_hours", maxPremiumPct: 2, closedMarket: "wait", maxLastClosePremiumPct: null },
      pricingPolicy: "STRICT_MARKET_HOURS",
      maxPriceImpactBps: 300,
      minLiquidityUsd: null,
      maxFeePct: 2,
      feePolicy: "individual",
      maxLegFeePct: null,
      feeLevel: "economy",
      dex: "auto",
      slippageBps: 100,
      minTradeUsd: null,
      maxTradeUsd: null,
      walletId: "w",
      destination: { mode: "hold" },
    } as unknown as StrategyRow;
    // The hash of the canonical form this configuration has always had (computed by the code before lanes existed).
    const legacy = {
      allocation: s.allocation,
      baskets: [
        {
          id: "b",
          items: [
            ["0xaaaa", 7_000],
            ["0xbbbb", 3_000, ["0xcccc"]],
          ],
        },
      ],
      maxAssetsPerBuy: 1,
      catchUpBps: 10_000,
      unavailableFunds: "keep",
      stockRules: s.stockRules,
      maxPriceImpactBps: 300,
      minLiquidityUsd: null,
      maxFeePct: 2,
      feeLevel: "economy",
      dex: "auto",
      slippageBps: 100,
      minTradeUsd: null,
      maxTradeUsd: null,
      walletId: "w",
      destination: { mode: "hold" },
    };
    const canonical = (v: unknown): string => {
      if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
      if (v && typeof v === "object")
        return `{${Object.keys(v)
          .sort()
          .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
          .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
          .join(",")}}`;
      return JSON.stringify(v ?? null);
    };
    expect(configFingerprint(store, s)).toBe(createHash("sha256").update(canonical(legacy)).digest("hex").slice(0, 16));
  });
});

describe("a change that retires the plans of a strategy with lanes", () => {
  it("leaves a share waiting for its venue's smallest order alone while the token's own weight in the whole basket stays", async () => {
    await withSeed(rig);
    const [SMALL, OTHER] = [BSC_TOKEN, `0x${"3".repeat(40)}`];
    seedToken(rig.app, "bsc", OTHER, "BSC2");
    const eth = await deriveWallet(rig, "ethereum");
    const items = (ethBps: number, small: number, other: number) => [
      { token: ETH_TOKEN, weightBps: ethBps },
      { token: SMALL, weightBps: small, chain: "bsc" as const },
      { token: OTHER, weightBps: other, chain: "bsc" as const },
    ];
    const basket = await makeBasket(rig, "ethereum", items(5_000, 1_000, 4_000));
    strategy = await makeStrategy(rig, eth.id, basket.id, { maxAssetsPerBuy: "all" });
    bscWalletId = strategy.lanes[1]?.walletId ?? "";
    stubLaneChains(rig.app);
    const stubbed = rig.app.chains.get.bind(rig.app.chains);
    const minBuy = (t: { address: string }) => (t.address === SMALL ? { usd: 5, venue: "v", reason: "r", source: "s", measuredAt: "2026-12-22" } : null);
    rig.app.chains.get = (chain) => Object.assign(stubbed(chain), { minBuy });
    const none = { source: "v2", router: null, executable: true, amountOut: "1", priceImpactBps: 3_000, error: null };
    rig.app.store.setKv(`tradability:bsc:${SMALL}`, {
      chain: "bsc",
      token: SMALL,
      checkedAt: new Date().toISOString(),
      sizes: [{ usd: 1, amountIn: "1", status: "EXCESSIVE_PRICE_IMPACT", reason: null, buy: none, sell: none, alternatives: [], roundTripCostPct: 60 }],
      status: "EXCESSIVE_PRICE_IMPACT",
    });
    deposit(bscWalletId, "bsc", "USDT", 10);
    await rig.app.scheduler.run(row(), "owner");
    const kept = () => rig.app.store.openCredits(strategy.id).filter((c) => c.reservedFor === SMALL);
    expect(kept().map((c) => c.amount)).toEqual([usd(1).toString()]);
    const edit = (next: ReturnType<typeof items>) => rig.app.store.saveBasket(basket.id, { ...rig.app.store.getBasket(basket.id)!, items: next });
    edit(items(6_000, 1_000, 3_000));
    expect(replanStrategy(rig.app.store, row(), { dryRun: false }).staleReservations).toEqual([]);
    edit(items(6_000, 2_000, 2_000));
    expect(replanStrategy(rig.app.store, row(), { dryRun: false }).staleReservations).toHaveLength(1);
  });

  it("retires the unsigned buys of every lane and gives each lane's money back on its own wallet", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 10);
    await rig.app.scheduler.run(row(), "owner");
    expect(executions().filter((e) => e.status === "pending")).toHaveLength(2);

    const edit = {
      name: "Mix",
      chain: "ethereum",
      items: [
        { token: ETH_TOKEN, weightBps: 5_000 },
        { token: BSC_TOKEN, weightBps: 5_000, chain: "bsc" },
      ],
    };
    expect((await rig.call("PUT", `/api/baskets/${basketId}`, edit)).status).toBe(200);
    expect(executions().map((e) => e.status)).toEqual(["cancelled", "cancelled"]);
    // Free money again on the wallet it came from, never on the other lane's.
    expect(rig.app.store.spendableCredits(strategy.id, ethWalletId).map((c) => [c.amount, c.reservedFor])).toEqual([[usd(6).toString(), null]]);
    expect(rig.app.store.spendableCredits(strategy.id, bscWalletId).map((c) => [c.amount, c.reservedFor])).toEqual([[usd(4).toString(), null]]);
    // And what was owed to a lane stays owed.
    expect(rig.app.store.openCredits(strategy.id).filter((c) => c.reservedForLane !== null)).toHaveLength(2);
    // A second look finds nothing left to retire.
    const again = replanStrategy(rig.app.store, row(), { dryRun: true });
    expect(again.staleBuys).toEqual([]);
    expect(again.staleReservations).toEqual([]);
  });

  it("keeps money reserved for a token on another chain while that token is in the basket", async () => {
    await setup();
    // Money a lane kept for its token (a buy that couldn't be made): reserved for BSCT on the BNB Smart Chain wallet.
    rig.app.store.addCredit({
      strategyId: strategy.id,
      walletId: bscWalletId,
      depositId: null,
      asset: stable("bsc", "USDT"),
      amount: "1000000",
      reservedFor: BSC_TOKEN,
    });
    expect(replanStrategy(rig.app.store, row(), { dryRun: true }).staleReservations).toEqual([]);
    // The token leaves the basket: the reservation is free again.
    const edit = { name: "Mix", chain: "ethereum", items: [{ token: ETH_TOKEN, weightBps: 10_000 }] };
    expect((await rig.call("PUT", `/api/baskets/${basketId}`, edit)).status).toBe(200);
    const open = rig.app.store.openCredits(strategy.id).find((c) => c.walletId === bscWalletId);
    expect(open?.reservedFor).toBeNull();
  });
});

describe("what a lane owes its tokens", () => {
  it("is kept per lane: a buy that went back to the pot makes its own lane's token owed, and a lane's batch clears only its own debts", async () => {
    await setup({ catchUpBps: 0 });
    const id = strategy.id;
    const e = (chain: "ethereum" | "bsc", token: string) =>
      ({
        kind: "auto_buy",
        strategyId: id,
        chain,
        assetOut: token,
        params: { plannedUsd: 5, legToken: token },
      }) as never;
    oweReturned(rig.app.store, e("bsc", BSC_TOKEN));
    oweReturned(rig.app.store, e("ethereum", ETH_TOKEN));
    expect([...readOwed(rig.app.store, id)]).toEqual([[ETH_TOKEN, 5]]);
    expect([...readOwed(rig.app.store, `${id}:bsc`)]).toEqual([[BSC_TOKEN, 5]]);
    expect(laneKey(laneViews(rig.app.store, row())[1]!)).toBe(`${id}:bsc`);
    expect(laneKey(laneViews(rig.app.store, row())[0]!)).toBe(id);

    // The primary lane buys with the money it has: it settles its own debts and leaves the other lane's alone.
    deposit(ethWalletId, "ethereum", "USDC", 10);
    expect(await rig.app.scheduler.run(row(), "owner")).toHaveLength(1);
    expect([...readOwed(rig.app.store, `${id}:bsc`)]).toEqual([[BSC_TOKEN, 5]]);
    writeOwed(rig.app.store, id, new Map());
    expect([...readOwed(rig.app.store, `${id}:bsc`)]).toEqual([[BSC_TOKEN, 5]]);
  });
});

describe("the story of a lane's batch", () => {
  it("is told on that lane's chain and wallet", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 10);
    await rig.app.scheduler.run(row(), "owner");
    const batches = rig.app.store.db.prepare("SELECT id, json_extract(plan, '$.lane') lane FROM batches ORDER BY created_at").all() as {
      id: string;
      lane: string | null;
    }[];
    expect(batches).toHaveLength(2);
    const traces = [];
    for (const b of batches) {
      const res = await rig.call<{ batch: { chain: string; walletId: string | null; walletAddress: string | null } }>("GET", `/api/activity/trace/${b.id}`);
      expect(res.status).toBe(200);
      traces.push(res.body.batch);
    }
    expect(traces.map((t) => [t.chain, t.walletId])).toEqual([
      ["ethereum", ethWalletId],
      ["bsc", bscWalletId],
    ]);
  });
});

describe("one lane that can't buy", () => {
  const kv = (key: string) => rig.app.store.getKv<{ until: number; reason: string }>(key);
  const buys = (chain: "ethereum" | "bsc") => executions().filter((e) => e.chain === chain);
  const skipped = (chain: "ethereum" | "bsc", n: number) => {
    const wallet = chain === "bsc" ? bscWalletId : ethWalletId;
    for (let i = 0; i < n; i++)
      rig.app.store.insertExecution({
        kind: "auto_buy",
        mode: "paper",
        status: "skipped",
        chain,
        walletId: wallet,
        depositId: null,
        strategyId: strategy.id,
        parentId: null,
        assetIn: stable(chain, "USDT"),
        assetOut: chain === "bsc" ? BSC_TOKEN : ETH_TOKEN,
        amountIn: "1000",
        toAddress: null,
      });
  };

  it("pauses that lane alone: a BNB wallet with no BNB for fees leaves the Ethereum lane buying", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 10);
    await rig.app.scheduler.run(row(), "owner");
    // The BNB lane's wallet has no BNB for the network fee when its buy comes to run.
    const get = vi.mocked(rig.app.chains.get);
    const unmocked = get.getMockImplementation()!;
    get.mockImplementation((chain) =>
      chain === "bsc"
        ? ({ ...unmocked(chain), getBalance: async (_wallet: string, asset: string) => (asset === "native" ? 0n : 10n ** 20n) } as never)
        : unmocked(chain),
    );
    const refused = await rig.app.executor.drive(buys("bsc")[0]!.id);
    expect(refused).toMatchObject({ status: "skipped", error: expect.stringMatching(/Not enough BNB for network fees/) });

    // Its own lane is paused; the strategy and the other lane are not.
    expect(kv(`cooldown:${strategy.id}:bsc`)!.until).toBeGreaterThan(Date.now());
    expect(kv(`cooldown:${strategy.id}`)).toBeNull();
    expect(kv(`cooldown:${strategy.id}:ethereum`)).toBeNull();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    const ethBefore = buys("ethereum").length;
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(ethBefore + 1);
    expect(buys("bsc")).toHaveLength(1);
    const lanes = laneViews(rig.app.store, row());
    expect(rig.app.scheduler.state(lanes[1]!).waitingReason).toMatch(/^Paused until \d\d:\d\d UTC: Not enough BNB for network fees/);
    expect(rig.app.scheduler.state(lanes[0]!).waitingReason).toBeNull();
    expect(rig.app.scheduler.state(row()).waitingReason).toMatch(/^BNB Smart Chain: Paused until/);
  });

  it("says which lane failed: an error one lane's run throws is that lane's reason, with its chain named, and the others still buy", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 10);
    const scheduler = rig.app.scheduler as unknown as { plan: (s: StrategyRow, ...rest: unknown[]) => Promise<unknown> };
    const plan = scheduler.plan.bind(scheduler);
    vi.spyOn(scheduler, "plan").mockImplementation(async (s, ...rest) => {
      if (s.chain === "bsc") throw new Error("rpc down");
      return plan(s, ...rest);
    });
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(1);
    const lanes = laneViews(rig.app.store, row());
    expect(rig.app.scheduler.state(lanes[1]!).waitingReason).toBe("rpc down");
    expect(rig.app.scheduler.state(lanes[0]!).waitingReason).toBeNull();
    expect(rig.app.scheduler.state(row()).waitingReason).toBe("BNB Smart Chain: rpc down");
    // A forced run still reports the failure to whoever forced it.
    await expect(rig.app.scheduler.run(row(), "owner")).rejects.toThrow("rpc down");
  });

  it("holds a lane's retry storm against that lane's own buys: the other lane's buys don't make one", async () => {
    await setup();
    skipped("bsc", 30);
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 10);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(1);
    expect(buys("bsc")).toHaveLength(30);
    expect(rig.app.scheduler.state(laneViews(rig.app.store, row())[1]!).waitingReason).toMatch(
      /retry storm: 30 buys planned in the last hour and none went through/,
    );
    expect(rig.app.scheduler.state(laneViews(rig.app.store, row())[0]!).waitingReason).toBeNull();
    expect(kv(`cooldown:${strategy.id}:bsc`)!.reason).toMatch(/retry storm/);
    expect(kv(`cooldown:${strategy.id}`)).toBeNull();
  });

  it("counts buys lane by lane: 20 and 20 on two lanes are no storm", async () => {
    await setup();
    skipped("bsc", 20);
    skipped("ethereum", 20);
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 10);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(21);
    expect(buys("bsc")).toHaveLength(21);
  });

  it("is lifted by a replan, which lifts a storm on every lane", async () => {
    await setup();
    const storm = { until: Date.now() + 3_600_000, reason: "retry storm: 30 buys planned in the last hour and none went through" };
    rig.app.store.setKv(`cooldown:${strategy.id}:bsc`, storm);
    rig.app.store.setKv(`cooldown:${strategy.id}:ethereum`, storm);
    deposit(ethWalletId, "ethereum", "USDC", 10);
    await rig.app.scheduler.run(row(), "owner");
    // A change of the weights retires the plan made before it, and with it a storm that was about that plan.
    const edit = {
      name: "Mix",
      chain: "ethereum",
      items: [
        { token: ETH_TOKEN, weightBps: 5_000 },
        { token: BSC_TOKEN, weightBps: 5_000, chain: "bsc" },
      ],
    };
    expect((await rig.call("PUT", `/api/baskets/${basketId}`, edit)).status).toBe(200);
    expect(kv(`cooldown:${strategy.id}:bsc`)).toBeNull();
    expect(kv(`cooldown:${strategy.id}:ethereum`)).toBeNull();
  });

  it("keeps the daily cap the strategy's: a lane that reaches it pauses every lane until the next UTC day", async () => {
    await setup({ dailyCapUsd: 5 });
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 10);
    await rig.app.scheduler.run(row(), "owner");
    stubLaneQuotes(rig.app);
    // The Ethereum lane's $6 buy is already counted against the day's $5: the BNB lane's buy meets the cap.
    rig.app.store.db.prepare("UPDATE executions SET usd_value = 6 WHERE id = ?").run(buys("ethereum")[0]!.id);
    const refused = await rig.app.executor.drive(buys("bsc")[0]!.id);
    expect(refused).toMatchObject({ status: "skipped", error: expect.stringMatching(/Daily cap of \$5 reached/) });
    expect(kv(`cooldown:${strategy.id}`)!.until).toBeGreaterThan(Date.now());
    expect(kv(`cooldown:${strategy.id}:bsc`)).toBeNull();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    const ethBefore = buys("ethereum").length;
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(ethBefore);
    for (const lane of laneViews(rig.app.store, row()))
      expect(rig.app.scheduler.state(lane).waitingReason).toMatch(/^Paused until \d\d:\d\d UTC: Daily cap of \$5 reached/);
  });

  it("keeps a single-chain strategy on the key it always had", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    const single = await makeStrategy(rig, eth.id, basket.id);
    stubLaneChains(rig.app);
    rig.app.store.setKv(`cooldown:${single.id}`, { until: Date.now() + 600_000, reason: "fee" });
    planDeposit(rig.app.store, wallet(eth.id), depositOf(rig.app, wallet(eth.id), stable("ethereum", "USDC"), usd(10)));
    await rig.app.scheduler.tick();
    expect(rig.app.store.listExecutions({ strategyId: single.id, limit: 10, offset: 0 }).total).toBe(0);
    expect(rig.app.scheduler.state(rig.app.store.getStrategy(single.id)!).waitingReason).toMatch(/^Paused until \d\d:\d\d UTC: fee/);
  });
});

describe("the stablecoin share of a deposit, on the lane it landed on", () => {
  async function setupCash(weights = { eth: 4_000, bsc: 4_000, cash: 2_000 }) {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [
      ...(weights.eth > 0 ? [{ token: ETH_TOKEN, weightBps: weights.eth }] : []),
      { token: BSC_TOKEN, weightBps: weights.bsc, chain: "bsc" as const },
      { token: "cash", weightBps: weights.cash },
    ]);
    strategy = await makeStrategy(rig, eth.id, basket.id);
    ethWalletId = eth.id;
    bscWalletId = strategy.lanes[1]?.walletId ?? "";
    basketId = basket.id;
    stubLaneChains(rig.app);
  }
  const cashBatches = () =>
    rig.app.store.db
      .prepare(
        "SELECT basket_id, total_usd, json_extract(plan, '$.lane') lane, json_extract(plan, '$.cashKeptUsd') kept FROM batches WHERE strategy_id = ? AND basket_id IS NULL",
      )
      .all(strategy.id);

  it("is booked as cash kept on that lane, and its tokens are bought with the tokens' share only", async () => {
    await setupCash();
    deposit(bscWalletId, "bsc", "USDT", 10);
    expect(await rig.app.scheduler.run(row(), "owner")).toHaveLength(1);
    const [buy] = executions();
    expect(buy).toMatchObject({ chain: "bsc", assetOut: BSC_TOKEN, amountIn: usd(4).toString() });
    expect(rig.app.store.keptCashCredits(strategy.id, bscWalletId)).toEqual([]);
    // What is open is only what is owed to the home chain, and that is its tokens' share: the cash share is not owed.
    expect(rig.app.store.openCredits(strategy.id).map((c) => [c.amount, c.reservedForLane])).toEqual([[usd(4).toString(), "ethereum"]]);
    expect(cashBatches()).toEqual([{ basket_id: null, total_usd: 2, lane: "bsc", kept: 2 }]);
    expect(rig.app.store.cashHeldUsd(strategy.id)).toBe(2);
  });

  it("is counted once in the strategy's books", async () => {
    await setupCash();
    deposit(bscWalletId, "bsc", "USDT", 10);
    deposit(ethWalletId, "ethereum", "USDC", 10);
    await rig.app.scheduler.run(row(), "owner");
    expect(rig.app.store.cashHeldUsd(strategy.id)).toBe(4);
    const books = reconcileStrategy(rig.app.store, strategy.id);
    expect(books?.assets.find((a) => a.asset === stable("bsc", "USDT"))).toMatchObject({
      deposited: usd(10).toString(),
      cashKept: usd(2).toString(),
      unexplained: "0",
    });
    expect(books?.assets.find((a) => a.asset === stable("ethereum", "USDC"))).toMatchObject({ cashKept: usd(2).toString(), unexplained: "0" });
  });

  it("is booked when the lane has no token of the basket to buy, and doesn't count as a run of the lane", async () => {
    await setupCash({ eth: 0, bsc: 8_000, cash: 2_000 });
    deposit(ethWalletId, "ethereum", "USDC", 10);
    expect(await rig.app.scheduler.run(row(), "owner")).toEqual([]);
    expect(cashBatches()).toEqual([{ basket_id: null, total_usd: 2, lane: null, kept: 2 }]);
    expect(rig.app.store.lastBatchAt(strategy.id)).toBeNull();
  });

  it("shows in the live figures: a batch that bought nothing is still real money kept", async () => {
    await setupCash();
    deposit(bscWalletId, "bsc", "USDT", 10);
    await rig.app.scheduler.run(row(), "owner");
    const since = new Date(Date.now() - 3_600_000).toISOString();
    expect(rig.app.store.cashKeptUsdSince(strategy.id, since, true)).toBe(2);
    expect(rig.app.store.cashKeptUsdSince(strategy.id, since, false)).toBe(2);
  });

  it("is booked for test money too, without a value that would count as real cash", async () => {
    await setupCash();
    planDeposit(rig.app.store, wallet(bscWalletId), depositOf(rig.app, wallet(bscWalletId), stable("bsc", "USDT"), usd(10), { simulated: true }));
    await rig.app.scheduler.run(row(), "owner");
    expect(cashBatches()).toEqual([{ basket_id: null, total_usd: 2, lane: "bsc", kept: 0 }]);
    expect(rig.app.store.cashHeldUsd(strategy.id)).toBe(0);
  });

  it("leaves what arrived for the lane whole for its tokens: the cash share was kept where the deposit landed", async () => {
    await setupCash();
    rig.app.store.addCredit({
      strategyId: strategy.id,
      walletId: ethWalletId,
      depositId: null,
      asset: stable("ethereum", "USDC"),
      amount: usd(4).toString(),
      transferredFrom: "t1",
    });
    await rig.app.scheduler.run(row(), "owner");
    expect(executions()).toHaveLength(1);
    expect(executions()[0]).toMatchObject({ chain: "ethereum", assetOut: ETH_TOKEN, amountIn: usd(4).toString() });
    expect(cashBatches()).toEqual([]);
  });
});
