import type { Strategy } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { creditMissedDeposits, planDeposit } from "../../src/engine/planner.ts";
import { bootLanes, deriveWallet, depositOf, makeBasket, makeStrategy, seedToken, stable, withSeed, type LaneRig } from "./rig.ts";

const ETH_TOKEN = `0x${"1".repeat(40)}`;
const BSC_TOKEN = `0x${"2".repeat(40)}`;
const USDC = 10n ** 6n;
const usd = (n: number) => BigInt(Math.round(n * 1e6));

let rig: LaneRig;
let strategy: Strategy;
let ethWalletId: string;
let bscWalletId: string;

async function setup(over: Record<string, unknown> = {}, weights = [6_000, 4_000]) {
  await withSeed(rig);
  const eth = await deriveWallet(rig, "ethereum");
  const basket = await makeBasket(rig, "ethereum", [
    { token: ETH_TOKEN, weightBps: weights[0] ?? 6_000 },
    { token: BSC_TOKEN, weightBps: weights[1] ?? 4_000, chain: "bsc" },
  ]);
  strategy = await makeStrategy(rig, eth.id, basket.id, over);
  ethWalletId = eth.id;
  bscWalletId = strategy.lanes[1]?.walletId ?? "";
  return basket;
}

const wallet = (id: string) => {
  const w = rig.app.store.getWallet(id);
  if (!w) throw new Error("no wallet");
  return w;
};
const credits = () =>
  rig.app.store
    .openCredits(strategy.id)
    .map((c) => ({ wallet: c.walletId === ethWalletId ? "eth" : "bsc", amount: BigInt(c.amount), lane: c.reservedForLane }))
    .sort((a, b) => (a.lane ?? "").localeCompare(b.lane ?? ""));

beforeEach(async () => {
  rig = await bootLanes();
  seedToken(rig.app, "ethereum", ETH_TOKEN, "ETHT");
  seedToken(rig.app, "bsc", BSC_TOKEN, "BSCT");
});
afterEach(() => rig.close());

describe("a deposit on the wallet of a strategy with lanes", () => {
  it("is credited as the share of the chain it landed on, and the share of every other lane owed to that lane", async () => {
    await setup();
    const d = depositOf(rig.app, wallet(ethWalletId), stable("ethereum", "USDC"), usd(10));
    expect(planDeposit(rig.app.store, wallet(ethWalletId), d)).toBe(1);
    expect(credits()).toEqual([
      { wallet: "eth", amount: usd(6), lane: null },
      { wallet: "eth", amount: usd(4), lane: "bsc" },
    ]);
  });

  it("takes the strategy's share of the deposit first, then splits that", async () => {
    await setup({ percentBps: 5_000 });
    planDeposit(rig.app.store, wallet(ethWalletId), depositOf(rig.app, wallet(ethWalletId), stable("ethereum", "USDT"), usd(10)));
    expect(credits()).toEqual([
      { wallet: "eth", amount: usd(3), lane: null },
      { wallet: "eth", amount: usd(2), lane: "bsc" },
    ]);
  });

  it("is split the same way on the other lane's wallet: its own share spends there, the rest is owed back", async () => {
    await setup();
    const d = depositOf(rig.app, wallet(bscWalletId), stable("bsc", "USDT"), usd(10));
    expect(planDeposit(rig.app.store, wallet(bscWalletId), d)).toBe(1);
    expect(credits()).toEqual([
      { wallet: "bsc", amount: usd(4), lane: null },
      { wallet: "bsc", amount: usd(6), lane: "ethereum" },
    ]);
  });

  it("adds up to the amount exactly: the lane it landed on keeps what rounding leaves", async () => {
    await setup({}, [6_667, 3_333]);
    const amount = 10n * USDC + 1n;
    planDeposit(rig.app.store, wallet(ethWalletId), depositOf(rig.app, wallet(ethWalletId), stable("ethereum", "USDC"), amount));
    const parts = credits();
    expect(parts.reduce((s, c) => s + c.amount, 0n)).toBe(amount);
    expect(parts.find((c) => c.lane === "bsc")?.amount).toBe((amount * 3_333n) / 10_000n);
  });

  it("is all of the landing lane's when the basket has no weight on the other chain any more", async () => {
    const basket = await setup();
    // Edited down to one chain: the strategy keeps its lanes (its history lives there), and the deposit stays where it landed.
    const edit = { name: basket.name, chain: "ethereum", items: [{ token: ETH_TOKEN, weightBps: 10_000 }] };
    expect((await rig.call("PUT", `/api/baskets/${basket.id}`, edit)).status).toBe(200);
    planDeposit(rig.app.store, wallet(ethWalletId), depositOf(rig.app, wallet(ethWalletId), stable("ethereum", "USDC"), usd(10)));
    expect(credits()).toEqual([{ wallet: "eth", amount: usd(10), lane: null }]);
  });

  it("is recorded and left alone when it is not USDT or USDC: only stablecoins are planned across chains", async () => {
    await setup();
    for (const asset of ["native", ETH_TOKEN, `0x${"d".repeat(40)}`]) {
      const d = depositOf(rig.app, wallet(ethWalletId), asset, usd(10));
      expect(planDeposit(rig.app.store, wallet(ethWalletId), d)).toBe(0);
    }
    expect(rig.app.store.openCredits(strategy.id)).toEqual([]);
    expect(rig.app.store.listDeposits({ walletId: ethWalletId, limit: 10, offset: 0 }).total).toBe(3);
  });

  it("follows the coins the strategy's triggers name, the same on every chain", async () => {
    await setup({ triggerAssets: [stable("ethereum", "USDC")] });
    const onEth = depositOf(rig.app, wallet(ethWalletId), stable("ethereum", "USDT"), usd(10));
    const onBsc = depositOf(rig.app, wallet(bscWalletId), stable("bsc", "USDT"), usd(10));
    expect(planDeposit(rig.app.store, wallet(ethWalletId), onEth)).toBe(0);
    expect(planDeposit(rig.app.store, wallet(bscWalletId), onBsc)).toBe(0);
    const usdcBsc = depositOf(rig.app, wallet(bscWalletId), stable("bsc", "USDC"), usd(10));
    expect(planDeposit(rig.app.store, wallet(bscWalletId), usdcBsc)).toBe(1);
  });

  it("is never credited twice: not by seeing it again, not by a catch-up, not after the basket's weights changed", async () => {
    const basket = await setup();
    const d = depositOf(rig.app, wallet(ethWalletId), stable("ethereum", "USDC"), usd(10));
    planDeposit(rig.app.store, wallet(ethWalletId), d);
    const first = credits();
    expect(first).toHaveLength(2);

    expect(planDeposit(rig.app.store, wallet(ethWalletId), d)).toBe(0);
    const created = rig.app.store.db.prepare("SELECT created_at FROM strategies WHERE id = ?").get(strategy.id) as { created_at: string };
    expect(creditMissedDeposits(rig.app.store, rig.app.store.getStrategy(strategy.id)!, created.created_at, 3_600, () => usd(1_000)).credited).toBe(0);

    const edit = {
      name: basket.name,
      chain: "ethereum",
      items: [
        { token: ETH_TOKEN, weightBps: 2_000 },
        { token: BSC_TOKEN, weightBps: 8_000, chain: "bsc" },
      ],
    };
    expect((await rig.call("PUT", `/api/baskets/${basket.id}`, edit)).status).toBe(200);
    expect(planDeposit(rig.app.store, wallet(ethWalletId), d)).toBe(0);
    expect(creditMissedDeposits(rig.app.store, rig.app.store.getStrategy(strategy.id)!, created.created_at, 3_600, () => usd(1_000)).credited).toBe(0);
    expect(credits()).toEqual(first);
  });

  it("is picked up on every lane wallet by a catch-up, once", async () => {
    await setup({ enabled: false });
    const onEth = depositOf(rig.app, wallet(ethWalletId), stable("ethereum", "USDC"), usd(10));
    const onBsc = depositOf(rig.app, wallet(bscWalletId), stable("bsc", "USDC"), usd(5));
    expect([onEth, onBsc]).toHaveLength(2);
    expect(rig.app.store.openCredits(strategy.id)).toEqual([]);
    const row = rig.app.store.getStrategy(strategy.id)!;
    const since = new Date(Date.now() - 60_000).toISOString();
    expect(creditMissedDeposits(rig.app.store, row, since, 3_600, () => 10n ** 30n).credited).toBe(2);
    expect(rig.app.store.openCredits(strategy.id)).toHaveLength(4);
    expect(creditMissedDeposits(rig.app.store, row, since, 3_600, () => 10n ** 30n).credited).toBe(0);
  });

  it("marks the credits of a simulated deposit as test money, every part of it", async () => {
    await setup();
    const d = depositOf(rig.app, wallet(ethWalletId), stable("ethereum", "USDC"), usd(10), { simulated: true });
    planDeposit(rig.app.store, wallet(ethWalletId), d);
    expect(rig.app.store.openCredits(strategy.id).map((c) => c.simulated)).toEqual([true, true]);
  });
});

describe("what a lane may spend", () => {
  it("is its own wallet's credits that are not owed to another lane; the owed part is in the pot but in no lane's plan", async () => {
    await setup();
    planDeposit(rig.app.store, wallet(ethWalletId), depositOf(rig.app, wallet(ethWalletId), stable("ethereum", "USDC"), usd(10)));
    planDeposit(rig.app.store, wallet(bscWalletId), depositOf(rig.app, wallet(bscWalletId), stable("bsc", "USDT"), usd(10)));
    const all = rig.app.store.openCredits(strategy.id);
    expect(all).toHaveLength(4);
    const spendableEth = rig.app.store.spendableCredits(strategy.id, ethWalletId);
    const spendableBsc = rig.app.store.spendableCredits(strategy.id, bscWalletId);
    expect(spendableEth.map((c) => [c.amount, c.reservedForLane])).toEqual([[usd(6).toString(), null]]);
    expect(spendableBsc.map((c) => [c.amount, c.reservedForLane])).toEqual([[usd(4).toString(), null]]);
  });
});

describe("the stablecoin share of a deposit", () => {
  const items = [
    { token: ETH_TOKEN, weightBps: 4_000 },
    { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" as const },
    { token: "cash", weightBps: 2_000 },
  ];
  async function setupCash(weights = items) {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", weights);
    strategy = await makeStrategy(rig, eth.id, basket.id);
    ethWalletId = eth.id;
    bscWalletId = strategy.lanes[1]?.walletId ?? "";
  }

  it("stays on the wallet the deposit landed on, whichever chain is the basket's home: it is never owed to another lane", async () => {
    await setupCash();
    planDeposit(rig.app.store, wallet(ethWalletId), depositOf(rig.app, wallet(ethWalletId), stable("ethereum", "USDC"), usd(10)));
    expect(credits()).toEqual([
      { wallet: "eth", amount: usd(4), lane: null },
      { wallet: "eth", amount: usd(4), lane: "bsc" },
      { wallet: "eth", amount: usd(2), lane: "cash" },
    ]);
    planDeposit(rig.app.store, wallet(bscWalletId), depositOf(rig.app, wallet(bscWalletId), stable("bsc", "USDT"), usd(10)));
    // The home chain is owed its tokens' share only; the cash share is not hers.
    expect(credits().filter((c) => c.wallet === "bsc")).toEqual([
      { wallet: "bsc", amount: usd(4), lane: null },
      { wallet: "bsc", amount: usd(2), lane: "cash" },
      { wallet: "bsc", amount: usd(4), lane: "ethereum" },
    ]);
  });

  it("is a credit no lane spends: the lane's pot has its tokens' share only", async () => {
    await setupCash();
    planDeposit(rig.app.store, wallet(bscWalletId), depositOf(rig.app, wallet(bscWalletId), stable("bsc", "USDC"), usd(10)));
    expect(rig.app.store.spendableCredits(strategy.id, bscWalletId).map((c) => c.amount)).toEqual([usd(4).toString()]);
    expect(rig.app.store.keptCashCredits(strategy.id, bscWalletId).map((c) => c.amount)).toEqual([usd(2).toString()]);
    expect(rig.app.store.keptCashCredits(strategy.id, ethWalletId)).toEqual([]);
  });

  it("adds up to the amount exactly: the tokens' part takes what rounding leaves", async () => {
    await setupCash([
      { token: ETH_TOKEN, weightBps: 3_333 },
      { token: BSC_TOKEN, weightBps: 3_333, chain: "bsc" as const },
      { token: "cash", weightBps: 3_334 },
    ]);
    const amount = 10n * USDC + 1n;
    planDeposit(rig.app.store, wallet(ethWalletId), depositOf(rig.app, wallet(ethWalletId), stable("ethereum", "USDC"), amount));
    const parts = credits();
    expect(parts.reduce((s, c) => s + c.amount, 0n)).toBe(amount);
    expect(parts.find((c) => c.lane === "bsc")?.amount).toBe((amount * 3_333n) / 10_000n);
    expect(parts.find((c) => c.lane === "cash")?.amount).toBe((amount * 3_334n) / 10_000n);
  });

  it("is the whole of what stays on a lane that has no token of the basket: no dust is left for tokens that are not there", async () => {
    await setupCash([
      { token: BSC_TOKEN, weightBps: 8_000, chain: "bsc" as const },
      { token: "cash", weightBps: 2_000 },
    ]);
    const amount = 10n * USDC + 3n;
    planDeposit(rig.app.store, wallet(ethWalletId), depositOf(rig.app, wallet(ethWalletId), stable("ethereum", "USDC"), amount));
    expect(credits()).toEqual([
      { wallet: "eth", amount: (amount * 8_000n) / 10_000n, lane: "bsc" },
      { wallet: "eth", amount: amount - (amount * 8_000n) / 10_000n, lane: "cash" },
    ]);
  });

  it("is not freed when a chain leaves the basket: it was never owed to a lane", async () => {
    await setupCash();
    planDeposit(rig.app.store, wallet(ethWalletId), depositOf(rig.app, wallet(ethWalletId), stable("ethereum", "USDC"), usd(10)));
    expect(rig.app.store.releaseLaneReservations(strategy.id, ["ethereum"])).toBe(1);
    expect(rig.app.store.keptCashCredits(strategy.id, ethWalletId).map((c) => c.amount)).toEqual([usd(2).toString()]);
  });

  it("is credited once, like every part of a deposit", async () => {
    await setupCash();
    const d = depositOf(rig.app, wallet(ethWalletId), stable("ethereum", "USDC"), usd(10));
    planDeposit(rig.app.store, wallet(ethWalletId), d);
    const first = credits();
    expect(planDeposit(rig.app.store, wallet(ethWalletId), d)).toBe(0);
    expect(credits()).toEqual(first);
  });

  it("marks the credit of a simulated deposit as test money too", async () => {
    await setupCash();
    planDeposit(rig.app.store, wallet(ethWalletId), depositOf(rig.app, wallet(ethWalletId), stable("ethereum", "USDC"), usd(10), { simulated: true }));
    expect(rig.app.store.openCredits(strategy.id).map((c) => c.simulated)).toEqual([true, true, true]);
  });
});
