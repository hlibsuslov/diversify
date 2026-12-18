import { createHash } from "node:crypto";
import type { Strategy } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Store, StrategyRow } from "../../src/db/store.ts";
import { laneKey, laneView, laneViews } from "../../src/engine/lanes.ts";
import { readOwed, writeOwed, oweReturned } from "../../src/engine/owed.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { allocationFingerprint, configFingerprint, replanStrategy } from "../../src/engine/replan.ts";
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
    expect([...(await rig.app.scheduler.holdingsUsd(home!)).keys()].sort()).toEqual(["cash", ETH_TOKEN].sort());
    expect([...(await rig.app.scheduler.holdingsUsd(remote!)).keys()].sort()).toEqual([BSC_TOKEN, ETH_TOKEN].sort());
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
