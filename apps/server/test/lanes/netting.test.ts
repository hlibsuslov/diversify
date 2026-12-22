import type { DepositSplit } from "@diversify/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { netOppositeDebts } from "../../src/engine/lane-netting.ts";
import { settleUnspent } from "../../src/engine/settlement.ts";
import { queueWithdrawal } from "../../src/engine/withdrawals.ts";
import { booksOf, creditLines, creditTotals, directWorld, reservedElsewhere, units, type DirectWorld } from "./direct-rig.ts";
import { FakeRelay } from "./funder-rig.ts";
import { stable } from "./rig.ts";

// What two lanes owe each other is settled in the books before anything is quoted: nothing moves, no unit is made or lost.

let w: DirectWorld;
afterEach(async () => {
  vi.restoreAllMocks();
  await w.rig.close();
});
const store = () => w.rig.app.store;
const strategy = () => store().getStrategy(w.strategy.id)!;
const net = () => netOppositeDebts(store(), strategy());
const owes = () => reservedElsewhere(w).map((c) => [store().getWallet(c.walletId)!.chain, c.amount, c.reservedForLane]);
const relay = new FakeRelay();
const funder = () =>
  new LaneFunder({
    store: store(),
    prices: w.rig.app.prices,
    chains: w.rig.app.chains,
    scheduler: w.rig.app.scheduler,
    vault: { unlocked: true },
    bus: w.rig.app.bus,
    config: { allowLive: true },
    relay,
  });
async function unchangedBy(work: () => unknown) {
  const before = creditTotals(w);
  await work();
  expect(creditTotals(w)).toEqual(before);
  expect(await booksOf(w)).toEqual({ balanced: true, unexplained: [] });
}

describe("two lanes that owe each other", () => {
  it("the same sum: both keep what they have, to the unit, across 6 and 18 decimals", async () => {
    w = await directWorld({ solBps: 5_000, bnbBps: 5_000 });
    w.deposit("sol", 10);
    w.deposit("bnb", 10);
    await unchangedBy(() => expect(net()).toMatchObject([{ coin: "USDT", usd: 5, simulated: false }]));
    expect(owes()).toEqual([]);
    expect(
      store()
        .spendableCredits(w.strategy.id, w.sol.id)
        .reduce((n, c) => n + BigInt(c.amount), 0n),
    ).toBe(units("solana", 10));
    expect(
      store()
        .spendableCredits(w.strategy.id, w.bnb.id)
        .reduce((n, c) => n + BigInt(c.amount), 0n),
    ).toBe(units("bsc", 10));
    // Again: nothing left to do.
    expect(net()).toEqual([]);
  });

  it("different sums: only the difference stays owed, in the direction it was", async () => {
    w = await directWorld(); // 70 / 30
    const id = w.deposit("sol", 5); // owes BNB Smart Chain 1.5
    w.deposit("bnb", 5); // owes Solana 3.5
    await unchangedBy(() => expect(net()).toMatchObject([{ usd: 1.5 }]));
    expect(owes()).toEqual([["bsc", units("bsc", 2).toString(), "solana"]]);
    // The deposit shows the freed part as money of the chain it landed on.
    const parts = (await w.rig.call<DepositSplit>("GET", `/api/deposits/${id}/split`)).body.strategies[0]?.parts;
    expect(parts).toMatchObject([{ chain: "solana", status: "scheduled", amount: "5000000" }]);
  });

  it("rounds down to the coarser unit and leaves the rest owed: a fraction of 18 decimals is never given to 6", async () => {
    w = await directWorld({ solBps: 5_000, bnbBps: 5_000 });
    w.deposit("sol", 10); // owes 5.000000
    const odd = 3n * 10n ** 18n + 123_456_789_012_345n;
    store().addCredit({
      strategyId: w.strategy.id,
      walletId: w.bnb.id,
      depositId: null,
      asset: stable("bsc", "USDT"),
      amount: odd.toString(),
      reservedForLane: "solana",
    });
    await unchangedBy(() => net());
    expect(owes()).toEqual([
      ["solana", (5_000_000n - 3_000_123n).toString(), "bsc"],
      ["bsc", (odd - 3_000_123n * 10n ** 12n).toString(), "solana"],
    ]);
  });

  it("several deposits on each side, one split where the sums meet, and the switch turned off later frees both its halves", async () => {
    w = await directWorld();
    for (const usd of [3, 4, 5]) w.deposit("sol", usd); // 0.9 + 1.2 + 1.5 = 3.6
    w.deposit("bnb", 3); // 2.1
    await unchangedBy(() => net());
    expect(owes()).toEqual([["solana", "1500000", "bsc"]]);
    w.deposit("bnb", 1); // 0.7 of the 1.5 that is left
    await unchangedBy(() => net());
    expect(owes()).toEqual([["solana", "800000", "bsc"]]);
    await unchangedBy(() => w.rig.call("PATCH", `/api/strategies/${w.strategy.id}/lane-transfers`, { on: false }));
    expect(owes()).toEqual([]);
  });

  it("never nets USDT against USDC, nor real money against test money", async () => {
    w = await directWorld();
    w.deposit("sol", 5, { coin: "USDT" });
    w.deposit("bnb", 5, { coin: "USDC" });
    w.deposit("bnb", 5, { coin: "USDT", simulated: true });
    const before = creditLines(w);
    expect(net()).toEqual([]);
    expect(creditLines(w)).toEqual(before);
  });

  it("takes a refund whole or not at all: the books find it by its transfer", async () => {
    w = await directWorld();
    const refund = (usd: number, from: string) =>
      store().addCredit({
        strategyId: w.strategy.id,
        walletId: w.sol.id,
        depositId: null,
        asset: stable("solana", "USDT"),
        amount: units("solana", usd).toString(),
        reservedForLane: "bsc",
        transferredFrom: from,
      });
    refund(5, "t1");
    w.deposit("bnb", 5); // owes 3.5: less than the refund
    expect(net()).toEqual([]);
    refund(2, "t2"); // this one fits
    const before = creditTotals(w);
    expect(net()).toMatchObject([{ usd: 2 }]);
    expect(creditTotals(w)).toEqual(before);
    expect(owes()).toEqual([
      ["solana", "5000000", "bsc"],
      ["bsc", units("bsc", 1.5).toString(), "solana"],
    ]);
  });

  it("is one transaction: a crash between its steps leaves everything as it was, and the next round does it once", async () => {
    w = await directWorld();
    w.deposit("sol", 5);
    w.deposit("bnb", 5);
    const before = creditLines(w);
    store().db.exec("CREATE TRIGGER crash BEFORE INSERT ON credits BEGIN SELECT RAISE(ABORT, 'crash'); END");
    expect(() => net()).toThrow(/crash/);
    expect(creditLines(w)).toEqual(before);
    expect((await booksOf(w)).balanced).toBe(true);
    store().db.exec("DROP TRIGGER crash");
    await unchangedBy(() => net());
    expect(owes()).toHaveLength(1);
  });
});

describe("a withdrawal cancelled after the netting", () => {
  it("gives its money back without the debt that was settled meanwhile", async () => {
    w = await directWorld({ solBps: 0, bnbBps: 10_000 }); // all a Solana deposit brings is owed to BNB Smart Chain
    w.deposit("sol", 10);
    const { id } = queueWithdrawal(store(), w.rig.app.bus, w.sol, {
      asset: stable("solana", "USDT"),
      amount: "4000000",
      to: store().getWallet(w.spare[0]!)!.address,
      mode: "paper",
      committed: 4_000_000n,
    });
    expect(owes()).toEqual([["solana", "6000000", "bsc"]]);
    store().addCredit({
      strategyId: w.strategy.id,
      walletId: w.bnb.id,
      depositId: null,
      asset: stable("bsc", "USDT"),
      amount: units("bsc", 6).toString(),
      reservedForLane: "solana",
    });
    expect(net()).toMatchObject([{ usd: 6 }]);
    expect(owes()).toEqual([]);
    store().db.prepare("UPDATE executions SET status = 'cancelled' WHERE id = ?").run(id);
    expect(settleUnspent(store(), store().getExecution(id)!, "cancelled")).toBeDefined();
    // The 4 that had left were never settled: they are owed again. The 6 that were, are not.
    expect(owes()).toEqual([["solana", "4000000", "bsc"]]);
    const free = store().spendableCredits(w.strategy.id, w.sol.id);
    expect(free.reduce((n, c) => n + BigInt(c.amount), 0n)).toBe(6_000_000n);
  });
});

describe("a cancelled withdrawal of a part of free money", () => {
  it("puts the credit back whole, with its deposit, when it was freed earlier (released:<lane>)", async () => {
    w = await directWorld({ solBps: 0, bnbBps: 10_000 });
    w.deposit("sol", 10);
    store().db.prepare("UPDATE credits SET reserved_for_lane = 'released:bsc' WHERE strategy_id = ?").run(w.strategy.id);
    const before = store().db.prepare("SELECT * FROM credits").all();
    const { id } = queueWithdrawal(store(), w.rig.app.bus, w.sol, {
      asset: stable("solana", "USDT"),
      amount: "4000000",
      to: store().getWallet(w.spare[0]!)!.address,
      mode: "paper",
      committed: 4_000_000n,
    });
    store().db.prepare("UPDATE executions SET status = 'cancelled' WHERE id = ?").run(id);
    settleUnspent(store(), store().getExecution(id)!, "cancelled");
    expect(store().db.prepare("SELECT * FROM credits").all()).toEqual(before);
  });
});

describe("the funder's round", () => {
  it("nets before it asks for any quote, with moves between chains off for everyone too, but not under the emergency stop", async () => {
    w = await directWorld({ solBps: 5_000, bnbBps: 5_000 });
    w.deposit("sol", 100);
    w.deposit("bnb", 100);
    store().updateSettings({ killSwitch: true });
    await funder().tick();
    expect(owes()).toHaveLength(2);
    store().updateSettings({ killSwitch: false, crossChain: { ...store().getSettings().crossChain, autoLanes: false } });
    await funder().tick();
    expect(owes()).toEqual([]);
    expect(relay.asked).toHaveLength(0);
    expect(store().listEvents({ type: "lanes.netted", limit: 5 })).toHaveLength(1);
  });

  it("checks a deposit that comes in while another is being valued before it nets or moves any part of it", async () => {
    w = await directWorld({ over: { minDepositUsd: 3 } });
    w.deposit("bnb", 5);
    const scheduler = w.rig.app.scheduler;
    const real = scheduler.depositUsd.bind(scheduler);
    let late = false;
    vi.spyOn(scheduler, "depositUsd").mockImplementation(async (d) => {
      if (!late) {
        late = true;
        w.deposit("sol", 2); // dust
      }
      return real(d);
    });
    await funder().tick();
    expect(owes()).toEqual([["bsc", units("bsc", 3.5).toString(), "solana"]]);
  });

  it("never nets a deposit that is set aside as dust", async () => {
    w = await directWorld({ over: { minDepositUsd: 3 } });
    w.deposit("sol", 2);
    w.deposit("bnb", 5);
    await funder().tick();
    expect(owes()).toEqual([["bsc", units("bsc", 3.5).toString(), "solana"]]);
  });
});
