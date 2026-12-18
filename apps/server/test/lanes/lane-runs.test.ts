import type { Preflight, Run, Strategy } from "@diversify/shared";
import type { ChainKey } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { planDeposit } from "../../src/engine/planner.ts";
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

/** Home chain Ethereum (60%), BNB Smart Chain (40%). */
async function setup() {
  await withSeed(rig);
  const eth = await deriveWallet(rig, "ethereum");
  const basket = await makeBasket(rig, "ethereum", [
    { token: ETH_TOKEN, weightBps: 6_000 },
    { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
  ]);
  strategy = await makeStrategy(rig, eth.id, basket.id);
  ethWalletId = eth.id;
  bscWalletId = strategy.lanes[1]?.walletId ?? "";
  stubLaneChains(rig.app);
  stubLaneQuotes(rig.app);
}
const wallet = (id: string) => {
  const w = rig.app.store.getWallet(id);
  if (!w) throw new Error("no wallet");
  return w;
};
const deposit = (walletId: string, chain: ChainKey, coin: "USDC" | "USDT", amount: number) =>
  planDeposit(rig.app.store, wallet(walletId), depositOf(rig.app, wallet(walletId), stable(chain, coin), usd(amount)));

beforeEach(async () => {
  rig = await bootLanes();
  seedToken(rig.app, "ethereum", ETH_TOKEN, "ETHT");
  seedToken(rig.app, "bsc", BSC_TOKEN, "BSCT");
  for (const chain of ["ethereum", "bsc"] as const) for (const coin of ["USDT", "USDC"] as const) seedToken(rig.app, chain, stable(chain, coin), coin, 6);
  vi.spyOn(rig.app.executor, "tick").mockResolvedValue(undefined as never);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rig.close();
});

describe("a one-time run on a lane", () => {
  const prepare = (body: Record<string, unknown>) =>
    rig.call<Run & { error?: string; message?: string }>("POST", "/api/runs", { strategyId: strategy.id, ...body });

  it("lists the strategy's wallets in the preflight and reads the funding of the lane asked for", async () => {
    await setup();
    deposit(bscWalletId, "bsc", "USDT", 10);
    const home = (await rig.call<Preflight>("GET", `/api/strategies/${strategy.id}/preflight`)).body;
    expect(home.chain).toBe("ethereum");
    expect(home.wallet.id).toBe(ethWalletId);
    expect(home.lanes?.map((l) => [l.chain, l.walletId])).toEqual([
      ["ethereum", ethWalletId],
      ["bsc", bscWalletId],
    ]);
    const lane = (await rig.call<Preflight>("GET", `/api/strategies/${strategy.id}/preflight?walletId=${bscWalletId}`)).body;
    expect(lane.chain).toBe("bsc");
    expect(lane.wallet.id).toBe(bscWalletId);
    expect(lane.funding.map((f) => f.asset)).toContain(stable("bsc", "USDT"));
    // Every funding asset is one of that chain, never the home chain's trigger address read there.
    expect(lane.funding.every((f) => f.asset === "native" || f.asset === stable("bsc", "USDT") || f.asset === stable("bsc", "USDC"))).toBe(true);
  });

  it("plans on the wallet it pays from: that lane's chain, tokens and wallet, and leaves the owed money alone", async () => {
    await setup();
    // 10 on Ethereum's wallet: 6 for Ethereum, 4 owed to BNB Smart Chain. BNB Smart Chain's wallet holds USDT of its own.
    deposit(ethWalletId, "ethereum", "USDC", 10);
    deposit(bscWalletId, "bsc", "USDT", 10);
    const owedBefore = rig.app.store.openCredits(strategy.id).filter((c) => c.reservedForLane !== null);

    const run = await prepare({ asset: stable("bsc", "USDT"), amount: usd(3).toString(), walletId: bscWalletId });
    expect(run.status, JSON.stringify(run.body ?? run)).toBe(200);
    const planned = run.body;
    expect(planned.preflight.chain).toBe("bsc");
    expect(planned.preflight.wallet.id).toBe(bscWalletId);
    expect(planned.bounds).toMatchObject({ asset: stable("bsc", "USDT"), amount: usd(3).toString(), tokens: [BSC_TOKEN], walletId: bscWalletId });
    expect(planned.legs.map((l) => [l.token, l.symbol, l.action])).toEqual([[BSC_TOKEN, "BSCT", "buy"]]);

    expect((await rig.call("POST", `/api/runs/${planned.id}/confirm`, { planHash: planned.planHash })).status).toBe(200);
    const executed = await rig.call<Run>("POST", `/api/runs/${planned.id}/execute`);
    expect(executed.status, JSON.stringify(executed.body)).toBe(200);
    const buys = rig.app.store.listExecutions({ strategyId: strategy.id, limit: 20, offset: 0 }).items;
    expect(buys.map((e) => [e.chain, e.walletId, e.assetIn, e.assetOut, e.amountIn])).toEqual([
      ["bsc", bscWalletId, stable("bsc", "USDT"), BSC_TOKEN, usd(3).toString()],
    ]);
    const batch = rig.app.store.db.prepare("SELECT json_extract(plan, '$.lane') lane FROM batches WHERE id = ?").get(buys[0]?.batchId ?? "");
    expect(batch).toEqual({ lane: "bsc" });
    // A credit is spent once: the run's own credit is consumed by its batch, and nothing owed was touched.
    expect(rig.app.store.openCredits(strategy.id).filter((c) => c.reservedForLane !== null)).toEqual(owedBefore);
    expect(rig.app.store.db.prepare("SELECT COUNT(*) n FROM credits WHERE note LIKE 'One-time run%'").get()).toEqual({ n: 1 });
    // Executing again starts nothing more.
    expect((await rig.call("POST", `/api/runs/${planned.id}/execute`)).status).toBe(200);
    expect(rig.app.store.listExecutions({ strategyId: strategy.id, limit: 20, offset: 0 }).total).toBe(1);
  });

  it("pays from the strategy's own wallet as it always did, whether or not the wallet is named", async () => {
    await setup();
    deposit(ethWalletId, "ethereum", "USDC", 10);
    const unnamed = await prepare({ asset: stable("ethereum", "USDC"), amount: usd(3).toString() });
    const named = await prepare({ asset: stable("ethereum", "USDC"), amount: usd(3).toString(), walletId: ethWalletId });
    expect(unnamed.status, JSON.stringify(unnamed.body)).toBe(200);
    expect(named.status, JSON.stringify(named.body)).toBe(200);
    for (const r of [unnamed.body, named.body]) {
      expect(r.preflight.chain).toBe("ethereum");
      expect(r.bounds.tokens).toEqual([ETH_TOKEN]);
      expect(Object.keys(r.bounds)).not.toContain("walletId");
    }
  });

  it("refuses a wallet that is not one of the strategy's lanes", async () => {
    await setup();
    const other = await deriveWallet(rig, "bsc", "Other");
    const refused = await prepare({ asset: stable("bsc", "USDT"), amount: usd(3).toString(), walletId: other.id });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("not_a_lane_wallet");
    const preflight = await rig.call<{ error: string }>("GET", `/api/strategies/${strategy.id}/preflight?walletId=${other.id}`);
    expect(preflight.status).toBe(400);
    expect(preflight.body.error).toBe("not_a_lane_wallet");
  });

  it("refuses another wallet on a strategy on one chain", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    strategy = await makeStrategy(rig, eth.id, basket.id);
    const other = await deriveWallet(rig, "ethereum", "Other");
    const refused = await prepare({ asset: stable("ethereum", "USDC"), amount: "1", walletId: other.id });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("not_a_lane_wallet");
  });
});
