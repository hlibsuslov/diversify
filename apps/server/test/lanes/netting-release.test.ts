import { afterEach, expect, it, vi } from "vitest";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { netDebts } from "../../src/engine/lane-netting.ts";
import { endMoves, releaseStrandedReservations, strategyChains } from "../../src/engine/lanes.ts";
import { directWorld, reservedElsewhere, units, type DirectWorld } from "./direct-rig.ts";
import { FakeRelay } from "./funder-rig.ts";
import { stable } from "./rig.ts";

let w: DirectWorld;
afterEach(async () => {
  vi.restoreAllMocks();
  await w.rig.close();
});

// A deposit's part for a lane that was freed once (the chain left the basket: "released:bsc"), then a chain netting points another
// part of the same deposit at that lane again. The next release of that lane writes "released:bsc" a second time: credits_deposit.
it("a deposit whose part for a lane was freed, then pointed there by a netting, can be freed again", async () => {
  w = await directWorld({ solBps: 3_334, bnbBps: 3_333, ethBps: 3_333 });
  const store = w.rig.app.store;
  const s = () => store.getStrategy(w.strategy.id)!;
  w.deposit("sol", 30); // owes BNB Smart Chain ~10 and Ethereum ~10
  // BNB Smart Chain leaves the basket: what is owed to it is freed (the funder's first step of a round).
  expect(store.releaseLaneReservations(s().id, ["solana", "ethereum"])).toBe(1);
  // It is back in the basket, and Ethereum holds money for it.
  store.addCredit({
    strategyId: s().id,
    walletId: w.eth!.id,
    depositId: null,
    asset: stable("ethereum", "USDT"),
    amount: units("ethereum", 20).toString(),
    reservedForLane: "bsc",
  });
  expect(netDebts(store, s())).toMatchObject([{ kind: "chain", lanes: ["solana", "ethereum", "bsc"] }]);
  expect(reservedElsewhere(w).map((c) => [store.getWallet(c.walletId)!.chain, c.reservedForLane])).toContainEqual(["solana", "bsc"]);
  // The owner turns "Moves between chains" off (or BNB Smart Chain leaves the basket again).
  expect(() => endMoves(store, s().id)).not.toThrow();
  expect(() => releaseStrandedReservations(store, s())).not.toThrow();
});

it("the owner's switch answers", async () => {
  w = await directWorld({ solBps: 3_334, bnbBps: 3_333, ethBps: 3_333 });
  const store = w.rig.app.store;
  const s = () => store.getStrategy(w.strategy.id)!;
  w.deposit("sol", 30);
  store.releaseLaneReservations(s().id, ["solana", "ethereum"]);
  store.addCredit({
    strategyId: s().id,
    walletId: w.eth!.id,
    depositId: null,
    asset: stable("ethereum", "USDT"),
    amount: units("ethereum", 20).toString(),
    reservedForLane: "bsc",
  });
  netDebts(store, s());
  const res = await w.rig.call("PATCH", `/api/strategies/${s().id}/lane-transfers`, { on: false });
  expect(res.status).toBe(200);
  expect(reservedElsewhere(w)).toEqual([]);
});

// The funder frees debts to a chain that left the basket at the start of a round, for every strategy, then settles each strategy's
// books after awaits (deposit values, peg prices, other strategies' quotes). An edit in between: the netting still sees the lane.
it("a debt is not pointed at a chain the basket has left", async () => {
  w = await directWorld({ solBps: 3_334, bnbBps: 3_333, ethBps: 3_333 });
  const store = w.rig.app.store;
  const s = () => store.getStrategy(w.strategy.id)!;
  const owe = (walletId: string, chain: "solana" | "bsc", to: string, usd: number) =>
    store.addCredit({
      strategyId: s().id,
      walletId,
      depositId: null,
      asset: stable(chain, "USDT"),
      amount: units(chain, usd).toString(),
      reservedForLane: to as never,
    });
  owe(w.sol.id, "solana", "bsc", 10);
  owe(w.bnb.id, "bsc", "ethereum", 10);
  // The owner takes the Ethereum token out of the basket.
  const basket = store.getBasket((s().allocation as { basketId: string }).basketId)!;
  const items = basket.items.filter((i) => i.chain !== "ethereum");
  const total = items.reduce((n, i) => n + i.weightBps, 0);
  items[0]!.weightBps += 10_000 - total;
  store.saveBasket(basket.id, { ...basket, items } as never);
  expect(strategyChains(store, s())).not.toContain("ethereum");

  const spendable = (walletId: string) => store.spendableCredits(s().id, walletId).reduce((n, c) => n + BigInt(c.amount), 0n);
  netDebts(store, s());
  releaseStrandedReservations(store, s()); // the next round
  // Without the netting: BNB Smart Chain keeps its 10 (freed) and is still owed Solana's 10.
  expect(spendable(w.sol.id)).toBe(0n);
});

it("a strategy whose money can't be freed doesn't keep another's set aside", async () => {
  w = await directWorld({ solBps: 3_334, bnbBps: 3_333, ethBps: 3_333 });
  const store = w.rig.app.store;
  w.deposit("sol", 30);
  store.setLaneTransfers(w.strategy.id, false);
  const real = store.getStrategy(w.strategy.id)!;
  vi.spyOn(store, "listStrategies").mockReturnValue([{ ...real, id: "broken", name: "Broken" }, real]);
  const release = store.releaseLaneReservations.bind(store);
  vi.spyOn(store, "releaseLaneReservations").mockImplementation((id, keep) => {
    if (id === "broken") throw new Error("its books can't be freed");
    return release(id, keep);
  });
  const { prices, chains, scheduler, bus } = w.rig.app;
  await new LaneFunder({ store, prices, chains, scheduler, vault: { unlocked: true }, bus, config: { allowLive: true }, relay: new FakeRelay() }).tick();
  expect(reservedElsewhere(w)).toEqual([]);
  expect(store.listEvents({ type: "lanes.funder", limit: 5 }).map((e) => e.message)).toContainEqual(expect.stringContaining("its books can't be freed"));
});

it("freed again and again, each part keeps a slot of its own", async () => {
  w = await directWorld({ solBps: 3_334, bnbBps: 3_333, ethBps: 3_333 });
  const store = w.rig.app.store;
  const dep = w.deposit("sol", 30);
  const total = () =>
    store.db
      .prepare("SELECT amount FROM credits WHERE strategy_id = ?")
      .all(w.strategy.id)
      .reduce((n, r) => n + BigInt((r as { amount: string }).amount), 0n);
  const before = total();
  const again = (id: string) => store.db.prepare("UPDATE credits SET reserved_for_lane = 'bsc' WHERE id = ?").run(id);
  // The part for BNB Smart Chain is freed, then two more parts of the same deposit come to be owed to it and are freed in turn.
  const rows = store.openCredits(w.strategy.id);
  expect(store.releaseLaneReservations(w.strategy.id, ["solana", "ethereum"])).toBe(1);
  for (const c of rows.filter((r) => r.reservedForLane !== "bsc").slice(0, 2)) {
    again(c.id);
    expect(store.releaseLaneReservations(w.strategy.id, ["solana", "ethereum"])).toBe(1);
  }
  expect(total()).toBe(before);
  expect(dep).toBeDefined();
  expect(store.spendableCredits(w.strategy.id, w.sol.id).reduce((n, c) => n + BigInt(c.amount), 0n)).toBeGreaterThan(0n);
});
