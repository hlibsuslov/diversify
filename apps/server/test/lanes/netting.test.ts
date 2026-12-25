import { type ChainKey, type DepositSplit, PEG_MAX_AGE_MS, type PegPrice } from "@diversify/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { netDebts, type PegReader } from "../../src/engine/lane-netting.ts";
import { settleUnspent } from "../../src/engine/settlement.ts";
import { queueWithdrawal } from "../../src/engine/withdrawals.ts";
import { booksOf, creditLines, creditTotals, directWorld, reservedElsewhere, units, type DirectWorld } from "./direct-rig.ts";
import { listBridgeOps } from "../../src/db/bridge-store.ts";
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
const net = () => netDebts(store(), strategy());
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
    await unchangedBy(() => expect(net()).toMatchObject([{ kind: "pair", coins: ["USDT", "USDT"], usd: 5, simulated: false }]));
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

  it("without a price never nets USDT against USDC, and never real money against test money", async () => {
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

// ---- ADR 0028: over all lanes, and USDT against USDC inside the peg band

type Lane = "sol" | "bnb" | "eth";
const CHAIN: Record<Lane, ChainKey> = { sol: "solana", bnb: "bsc", eth: "ethereum" };
const walletOf = (lane: Lane) => (lane === "sol" ? w.sol : lane === "bnb" ? w.bnb : w.eth!);
const three = () => directWorld({ solBps: 3_334, bnbBps: 3_333, ethBps: 3_333 });
/** A debt written straight into the books: `from` holds `usd` for `to`. */
function owe(from: Lane, to: Lane, usd: number, o: { coin?: "USDT" | "USDC"; simulated?: boolean; transferredFrom?: string } = {}): void {
  store().addCredit({
    strategyId: w.strategy.id,
    walletId: walletOf(from).id,
    depositId: null,
    asset: stable(CHAIN[from], o.coin ?? "USDT"),
    amount: units(CHAIN[from], usd).toString(),
    reservedForLane: CHAIN[to],
    simulated: o.simulated ?? false,
    ...(o.transferredFrom ? { transferredFrom: o.transferredFrom } : {}),
  });
}
/** What is owed, as "from>to coin dollars", summed and sorted. */
function debts(): string[] {
  const sums = new Map<string, bigint>();
  for (const c of reservedElsewhere(w)) {
    const chain = store().getWallet(c.walletId)!.chain;
    const key = `${chain}>${c.reservedForLane} ${c.asset === stable(chain, "USDT") ? "USDT" : "USDC"}${c.simulated ? " test" : ""}`;
    sums.set(key, (sums.get(key) ?? 0n) + BigInt(c.amount) / (chain === "bsc" ? 10n ** 12n : 1n));
  }
  return [...sums].map(([key, micros]) => `${key} ${Number(micros) / 1e6}`).sort();
}
/** A price read a second ago, or `ageMs` ago. */
const at = (usd: number, ageMs = 1_000): PegPrice => ({ usd, readAt: Date.now() - ageMs });
/** Every coin at the same price, read now. */
const pegged: PegReader = () => at(1);
const netWith = (pegs: PegReader) => netDebts(store(), strategy(), pegs);

describe("three lanes", () => {
  it("a debt that passes through a lane: the lane keeps its own and the first debt goes on to the third", async () => {
    w = await three();
    owe("sol", "bnb", 4);
    owe("bnb", "eth", 10);
    await unchangedBy(() => expect(net()).toMatchObject([{ kind: "chain", lanes: ["solana", "bsc", "ethereum"], usd: 4 }]));
    expect(debts()).toEqual(["bsc>ethereum USDT 6", "solana>ethereum USDT 4"]);
    expect(
      store()
        .spendableCredits(w.strategy.id, w.bnb.id)
        .reduce((n, c) => n + BigInt(c.amount), 0n),
    ).toBe(units("bsc", 4));
    expect(net()).toEqual([]);
  });

  it("a debt is not cut in two: each half could be too small to move, and money that would have moved would wait", async () => {
    w = await three();
    owe("sol", "bnb", 10);
    owe("bnb", "eth", 4);
    const before = creditLines(w);
    expect(net()).toEqual([]);
    expect(creditLines(w)).toEqual(before);
    // Solana owes Ethereum already: the part joins that debt.
    owe("sol", "eth", 1);
    await unchangedBy(() => expect(net()).toMatchObject([{ kind: "chain", usd: 4 }]));
    expect(debts()).toEqual(["solana>bsc USDT 6", "solana>ethereum USDT 5"]);
  });

  it("a circle of three closes: nobody owes anything, every unit where it was", async () => {
    w = await three();
    owe("sol", "bnb", 5);
    owe("bnb", "eth", 5);
    owe("eth", "sol", 5);
    await unchangedBy(() => expect(net().map((n) => n.kind)).toEqual(["chain", "pair"]));
    expect(debts()).toEqual([]);
  });

  it("deposits on all three: each deposit keeps one credit per lane and its whole sum, and only the difference stays owed", async () => {
    w = await three();
    const ids = [w.deposit("sol", 30), w.deposit("bnb", 30), w.deposit("eth", 30)];
    const perDeposit = () =>
      ids.map((id) =>
        store()
          .depositCredits(id)
          .reduce((n, c) => n + BigInt(c.amount), 0n),
      );
    const before = perDeposit();
    // Each lane holds 2 x $9.999 for the others (Solana's share is 33.34%) and is owed about as much.
    expect(debts()).toHaveLength(6);
    await unchangedBy(() => net());
    expect(debts()).toEqual(["bsc>solana USDT 0.003", "ethereum>solana USDT 0.003"]);
    expect(perDeposit()).toEqual(before);
    for (const id of ids) {
      const lanes = store()
        .depositCredits(id)
        .map((c) => c.reservedForLane)
        .filter((l) => l === null || !l.startsWith("released:"));
      expect(new Set(lanes).size).toBe(lanes.length);
    }
    // The deposit's split says the same: what was kept waits to be bought where it landed.
    const parts = (await w.rig.call<DepositSplit>("GET", `/api/deposits/${ids[0]}/split`)).body.strategies[0]?.parts;
    expect(parts).toMatchObject([{ chain: "solana", status: "scheduled", amount: "30000000" }]);
  });

  it("never owes more, to more lanes, than before: a debt is pointed on only in place of two", async () => {
    w = await three();
    owe("sol", "bnb", 3);
    owe("sol", "eth", 3);
    owe("bnb", "eth", 7);
    // Nothing is owed to Solana and BNB Smart Chain owes more than it is owed: Solana's $3 for it goes on to Ethereum.
    await unchangedBy(() => net());
    expect(debts()).toEqual(["bsc>ethereum USDT 4", "solana>ethereum USDT 6"]);
  });

  it("a part of a deposit whose part for the third lane is already in a transfer stays owed where it was", async () => {
    w = await three();
    const id = w.deposit("sol", 30);
    owe("bnb", "eth", 9);
    store().db.prepare("UPDATE credits SET batch_id = 'lane:t1' WHERE deposit_id = ? AND reserved_for_lane = 'ethereum'").run(id);
    const before = creditLines(w);
    expect(net()).toEqual([]);
    expect(creditLines(w)).toEqual(before);
  });

  it("a refund is never pointed at another lane, and what is kept for a token or in a batch is not read", async () => {
    w = await three();
    owe("sol", "bnb", 5, { transferredFrom: "t1" });
    owe("bnb", "eth", 5);
    owe("eth", "sol", 5);
    store().db.prepare("UPDATE credits SET reserved_for = 'token' WHERE wallet_id = ?").run(w.eth!.id);
    const before = store().db.prepare("SELECT * FROM credits ORDER BY rowid").all();
    expect(net()).toEqual([]);
    expect(store().db.prepare("SELECT * FROM credits ORDER BY rowid").all()).toEqual(before);
  });

  it("a debt that can go on only in part stays whole: two debts never become three", async () => {
    w = await three();
    owe("sol", "bnb", 3);
    owe("sol", "bnb", 7, { transferredFrom: "t1" }); // a refund: never pointed elsewhere
    owe("bnb", "eth", 10);
    const before = creditLines(w);
    expect(net()).toEqual([]);
    expect(creditLines(w)).toEqual(before);
    // Once Solana owes Ethereum anyway, the part joins that debt: three debts before, three after, $3 less owed.
    owe("sol", "eth", 1);
    await unchangedBy(() => expect(net()).toMatchObject([{ kind: "chain", usd: 3 }]));
    expect(debts()).toEqual(["bsc>ethereum USDT 7", "solana>bsc USDT 7", "solana>ethereum USDT 4"]);
  });

  it("is one transaction over all its steps: a crash in the second leaves the first undone too", async () => {
    w = await three();
    owe("sol", "bnb", 5);
    owe("bnb", "eth", 5);
    owe("eth", "sol", 2);
    const before = creditLines(w);
    // The first step only relabels; the pair that follows splits a credit.
    store().db.exec("CREATE TRIGGER crash BEFORE INSERT ON credits BEGIN SELECT RAISE(ABORT, 'crash'); END");
    expect(() => net()).toThrow(/crash/);
    expect(creditLines(w)).toEqual(before);
    store().db.exec("DROP TRIGGER crash");
    await unchangedBy(() => net());
    expect(debts()).toEqual(["solana>ethereum USDT 3"]);
  });
});

describe("USDT against USDC", () => {
  const split = async () => {
    w = await directWorld();
    w.deposit("sol", 7, { coin: "USDC" }); // owes BNB Smart Chain 2.1
    w.deposit("bnb", 3, { coin: "USDT" }); // owes Solana 2.1
  };

  it("cancel at face value while both hold their peg; each lane keeps the coin it holds", async () => {
    await split();
    await unchangedBy(() => expect(netWith(pegged)).toMatchObject([{ kind: "pair", usd: 2.1 }]));
    expect(debts()).toEqual([]);
    const coins = (walletId: string) => [
      ...new Set(
        store()
          .spendableCredits(w.strategy.id, walletId)
          .map((c) => c.asset),
      ),
    ];
    expect(coins(w.sol.id)).toEqual([stable("solana", "USDC")]);
    expect(coins(w.bnb.id)).toEqual([stable("bsc", "USDT")]);
  });

  it.each([
    ["a price is missing", (chain: ChainKey) => (chain === "bsc" ? null : at(1))],
    ["a price is older than 15 minutes", (chain: ChainKey) => at(1, chain === "bsc" ? PEG_MAX_AGE_MS + 1_000 : 1_000)],
    ["a price is dated in the future", (chain: ChainKey) => at(1, chain === "bsc" ? -60_000 : 1_000)],
    ["one coin is 0.3% off $1", (chain: ChainKey) => at(chain === "bsc" ? 0.997 : 1)],
    ["both are near $1 and 0.35% apart", (chain: ChainKey) => at(chain === "bsc" ? 1.002 : 0.9985)],
    ["a price is no number", (chain: ChainKey) => at(chain === "bsc" ? Number.NaN : 1)],
  ] as const)("nothing is netted when %s", async (_, pegs) => {
    await split();
    const before = creditLines(w);
    expect(netWith(pegs)).toEqual([]);
    expect(creditLines(w)).toEqual(before);
  });

  it("the edge of the band still nets: 0.25% from $1 on one side", async () => {
    await split();
    expect(netWith((chain) => at(chain === "bsc" ? 0.9975 : 1))).toHaveLength(1);
  });

  it("the same coin needs no price, and is netted before the other coin", async () => {
    w = await directWorld();
    w.deposit("sol", 7, { coin: "USDT" }); // owes 2.1 in USDT
    w.deposit("sol", 7, { coin: "USDC" }); // owes 2.1 in USDC
    w.deposit("bnb", 3, { coin: "USDT" }); // owes 2.1
    await unchangedBy(() => expect(net()).toMatchObject([{ coins: ["USDT", "USDT"], usd: 2.1 }]));
    expect(debts()).toEqual(["solana>bsc USDC 2.1"]);
  });

  it("real money and test money never meet, whatever the coins", async () => {
    await split();
    store().db.prepare("UPDATE credits SET simulated = 1 WHERE wallet_id = ?").run(w.bnb.id);
    const before = creditLines(w);
    expect(netWith(pegged)).toEqual([]);
    expect(creditLines(w)).toEqual(before);
  });

  it("across coins over three lanes: Solana keeps its USDC, and BNB Smart Chain's USDT goes on to Ethereum", async () => {
    w = await three();
    owe("bnb", "sol", 5, { coin: "USDT" });
    owe("sol", "eth", 8, { coin: "USDC" });
    await unchangedBy(() => expect(netWith(pegged)).toMatchObject([{ kind: "chain", coins: ["USDT", "USDC"], usd: 5 }]));
    expect(debts()).toEqual(["bsc>ethereum USDT 5", "solana>ethereum USDC 3"]);
  });
});

describe("the funder's round, across coins", () => {
  const pegs = (price: (chain: ChainKey) => PegPrice | null) => {
    const prices = w.rig.app.prices;
    return vi.spyOn(prices, "pegPrice").mockImplementation(async (chain) => price(chain));
  };

  it("reads the two prices, nets, and says in the log who kept what", async () => {
    w = await directWorld();
    w.deposit("sol", 7, { coin: "USDC" });
    w.deposit("bnb", 3, { coin: "USDT" });
    const read = pegs(() => at(1));
    await funder().tick();
    expect(debts()).toEqual([]);
    expect(read.mock.calls.map(([chain, asset]) => `${chain}:${asset}`).sort()).toEqual(
      [`bsc:${stable("bsc", "USDT")}`, `solana:${stable("solana", "USDC")}`].sort(),
    );
    expect(relay.asked).toHaveLength(0);
    expect(store().listEvents({ type: "lanes.netted", limit: 5 })[0]?.message).toBe(
      `${w.strategy.name}: BNB Smart Chain owed Solana $2.10 in USDT and was owed it in USDC; each keeps its own`,
    );
  });

  it("asks for no price while only one coin is owed, and nets nothing across coins when the price can't be read", async () => {
    w = await directWorld();
    w.deposit("sol", 7, { coin: "USDT" });
    w.deposit("bnb", 3, { coin: "USDT" });
    const read = pegs(() => {
      throw new Error("no price");
    });
    await funder().tick();
    expect(read).not.toHaveBeenCalled();
    expect(debts()).toEqual([]);
    w.deposit("sol", 7, { coin: "USDC" });
    w.deposit("bnb", 3, { coin: "USDT" });
    await funder().tick();
    expect(read).toHaveBeenCalled();
    expect(debts()).toEqual(["bsc>solana USDT 2.1", "solana>bsc USDC 2.1"]);
  });

  it("is no approval: what is left after netting still waits for the owner's approval of its first transfer", async () => {
    w = await three();
    store().db.prepare("DELETE FROM lane_approvals").run();
    owe("eth", "bnb", 6, { coin: "USDC" });
    owe("bnb", "eth", 56, { coin: "USDT" });
    pegs(() => at(1));
    const out = await funder().tick();
    expect(out).toMatchObject([{ outcome: "proposed" }]);
    const ops = listBridgeOps(store(), {});
    expect(ops).toMatchObject([{ kind: "lane", state: "PLANNED", approvedBy: null, sourceChain: "bsc", destChain: "ethereum" }]);
    expect(ops[0]!.sourceTxs).toEqual([]);
    expect(Number(ops[0]!.amount)).toBe(Number(units("bsc", 50)));
    expect(store().db.prepare("SELECT COUNT(*) n FROM lane_approvals").get()).toEqual({ n: 0 });
  });

  it("a three-lane chain says which debt now goes where", async () => {
    w = await three();
    owe("sol", "bnb", 4);
    owe("bnb", "eth", 10);
    await funder().tick();
    expect(store().listEvents({ type: "lanes.netted", limit: 5 })[0]?.message).toBe(
      `${w.strategy.name}: BNB Smart Chain keeps $4.00 in USDT it owed Ethereum; Solana now owes Ethereum its $4.00 in USDT`,
    );
  });
});
