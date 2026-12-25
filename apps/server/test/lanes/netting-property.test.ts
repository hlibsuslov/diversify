import {
  nextNetting,
  pegHolds,
  pegOf,
  PEG_BAND_PCT,
  PEG_MAX_AGE_MS,
  PEG_VETO_AGE_MS,
  stepKey,
  type ChainKey,
  type LaneDebt,
  type PegPrice,
} from "@diversify/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { netDebts, type PegReader } from "../../src/engine/lane-netting.ts";
import { booksOf, directWorld, type DirectWorld } from "./direct-rig.ts";
import { stable } from "./rig.ts";

// ADR 0028 as properties: whatever debts, lanes, coins and decimals, netting keeps every unit where it was and never adds a debt.

/** A linear congruential generator: the same books on every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]! };
}

describe("which debts cancel (pure)", () => {
  const debt = (key: string, from: ChainKey, to: ChainKey, micros: number, coin: "USDT" | "USDC" = "USDT"): LaneDebt => ({
    key,
    from,
    to,
    coin,
    micros: BigInt(micros),
  });

  it("the same coin before the other, a pair before a chain, the larger sum first", () => {
    const debts = [
      debt("a", "solana", "bsc", 5),
      debt("b", "bsc", "solana", 9, "USDC"),
      debt("c", "bsc", "ethereum", 7),
      debt("d", "bsc", "solana", 2),
      debt("e", "ethereum", "bsc", 1),
    ];
    const all = { sameValue: () => true };
    // The pair in one coin, though the chain through BNB Smart Chain is larger; the larger of two pairs (b, across coins) comes later.
    expect(nextNetting(debts, all)).toEqual({ passes: "d", keeps: "a", kind: "pair", micros: 2n });
    const both = (x: string, y: string) => [stepKey({ passes: x, keeps: y }), stepKey({ passes: y, keeps: x })];
    // Then the other pair in one coin, small as it is; then the chain in one coin; the larger pair across coins waits for them.
    expect(nextNetting(debts, { ...all, tried: new Set(both("a", "d")) })).toEqual({ passes: "c", keeps: "e", kind: "pair", micros: 1n });
    const tried = new Set([...both("a", "d"), ...both("c", "e")]);
    expect(nextNetting(debts, { ...all, tried })).toEqual({ passes: "a", keeps: "c", kind: "chain", micros: 5n });
    expect(nextNetting([debts[0]!, debts[1]!], all)).toMatchObject({ kind: "pair", micros: 5n });
    // Without a word on the coins' value, two coins never cancel.
    expect(nextNetting([debts[0]!, debts[1]!])).toBeNull();
    expect(nextNetting([debts[0]!, debts[1]!], { sameValue: () => false })).toBeNull();
  });

  it("nothing meets: debts that only leave a lane, or only reach it, an empty one, one owed to itself", () => {
    expect(nextNetting([debt("a", "solana", "bsc", 5), debt("b", "solana", "ethereum", 5)])).toBeNull();
    expect(nextNetting([debt("a", "solana", "bsc", 5), debt("b", "ethereum", "bsc", 5)])).toBeNull();
    expect(nextNetting([debt("a", "solana", "bsc", 0), debt("b", "bsc", "solana", 5)])).toBeNull();
    expect(nextNetting([debt("a", "solana", "solana", 5), debt("b", "solana", "bsc", 5)])).toBeNull();
  });

  it("random books netted to the end: balances kept, no debt grows, never more debts, none cut in two, no pair left", () => {
    const chains: ChainKey[] = ["solana", "bsc", "ethereum", "sepolia"];
    const r = rng(7);
    for (let run = 0; run < 400; run++) {
      const lanes = chains.slice(0, 2 + r.int(3));
      let debts: LaneDebt[] = [];
      for (const from of lanes)
        for (const to of lanes)
          for (const coin of ["USDT", "USDC"] as const)
            if (from !== to && r.next() < 0.45) debts.push(debt(`${from}>${to}:${coin}`, from, to, 1 + r.int(run % 3 === 0 ? 5 : 5_000_000), coin));
      const across = r.next() < 0.6;
      const balance = (list: LaneDebt[], lane: ChainKey, coin?: string) =>
        list.reduce((n, d) => (coin && d.coin !== coin ? n : n + (d.from === lane ? d.micros : 0n) - (d.to === lane ? d.micros : 0n)), 0n);
      const owes = (list: LaneDebt[], lane: ChainKey) => list.reduce((n, d) => n + (d.from === lane ? d.micros : 0n), 0n);
      const owed = (list: LaneDebt[], lane: ChainKey) => list.reduce((n, d) => n + (d.to === lane ? d.micros : 0n), 0n);
      const before = debts;
      for (let steps = 0; ; steps++) {
        expect(steps).toBeLessThan(200);
        const step = nextNetting(debts, { sameValue: () => across });
        if (!step) break;
        const [passes, keeps] = [debts.find((d) => d.key === step.passes)!, debts.find((d) => d.key === step.keeps)!];
        expect(step.micros).toBe(passes.micros < keeps.micros ? passes.micros : keeps.micros);
        // What the books do with a step: the lane in the middle keeps its own, and the debt owed to it goes on (a pair: is kept too).
        const next = debts.map((d) => ({ ...d, micros: d === passes || d === keeps ? d.micros - step.micros : d.micros }));
        if (step.kind === "chain") {
          const key = `${passes.from}>${keeps.to}:${passes.coin}`;
          const onward = next.find((d) => d.key === key);
          if (onward) onward.micros += step.micros;
          else next.push(debt(key, passes.from, keeps.to, Number(step.micros), passes.coin));
        }
        const live = next.filter((d) => d.micros > 0n);
        expect(live.length).toBeLessThanOrEqual(debts.length);
        debts = live;
      }
      for (const lane of lanes) {
        expect(balance(debts, lane)).toBe(balance(before, lane));
        expect(owes(debts, lane)).toBeLessThanOrEqual(owes(before, lane));
        expect(owed(debts, lane)).toBeLessThanOrEqual(owed(before, lane));
        if (!across) for (const coin of ["USDT", "USDC"]) expect(balance(debts, lane, coin)).toBe(balance(before, lane, coin));
      }
      // Netted to the end: no two lanes owe each other (in one coin, or in any while both coins are worth the same), and where a
      // lane still owes and is owed, the debt owed to it is larger than what it owes on and has no debt to join.
      for (const d of debts)
        for (const e of debts) {
          if (d === e || e.from !== d.to || (!across && d.coin !== e.coin)) continue;
          expect(e.to).not.toBe(d.from);
          expect(d.micros).toBeGreaterThan(e.micros);
          expect(debts.some((x) => x.from === d.from && x.to === e.to && x.coin === d.coin)).toBe(false);
        }
    }
  });
});

describe("the peg band (pure)", () => {
  const now = 1_800_000_000_000;
  const p = (usd: number, ageMs = 0): PegPrice => ({ usd, readAt: now - ageMs });
  const edge = PEG_BAND_PCT / 100;

  it("holds only with two fresh prices near $1 and near each other", () => {
    expect(pegHolds(p(1), p(1), now)).toBe(true);
    expect(pegHolds(p(1 - edge), p(1), now)).toBe(true);
    expect(pegHolds(p(1 + edge), p(1), now)).toBe(true);
    expect(pegHolds(p(1 - edge - 0.0001), p(1), now)).toBe(false);
    expect(pegHolds(p(1 + edge), p(1 - edge), now)).toBe(false);
    expect(pegHolds(p(1.002), p(0.9996), now)).toBe(true);
    expect(pegHolds(p(1, PEG_MAX_AGE_MS), p(1), now)).toBe(true);
    expect(pegHolds(p(1, PEG_MAX_AGE_MS + 1), p(1), now)).toBe(false);
    expect(pegHolds(p(1), p(1, -1), now)).toBe(false);
    expect(pegHolds(null, p(1), now)).toBe(false);
    expect(pegHolds(p(1), undefined, now)).toBe(false);
    expect(pegHolds(p(Number.NaN), p(1), now)).toBe(false);
    expect(pegHolds(p(0), p(0), now)).toBe(false);
  });
});

describe("a coin's peg by its sources (pure)", () => {
  const now = 1_800_000_000_000;
  const r = (source: string, usd: number, ageMs = 1_000) => ({ source, usd, readAt: now - ageMs });

  it("needs two sources fresh and inside the band, and none of the last day outside it", () => {
    expect(pegOf([r("pools", 0.9996), r("defillama", 1.0002)], now)).toEqual({ usd: 0.9996, readAt: now - 1_000 });
    expect(pegOf([r("pools", 1), r("defillama", 0.999, 60_000)], now)).toEqual({ usd: 0.999, readAt: now - 60_000 });
    expect(pegOf([], now)).toBeNull();
    expect(pegOf([r("pools", 1)], now)).toBeNull();
    // Twice the same source is one source; its newest reading speaks.
    expect(pegOf([r("pools", 1), r("pools", 1, 5_000)], now)).toBeNull();
    expect(pegOf([r("pools", 1), r("defillama", 1, PEG_MAX_AGE_MS + 1)], now)).toBeNull();
    expect(pegOf([r("pools", 1), r("defillama", 0.997)], now)).toBeNull();
    expect(pegOf([r("pools", 1), r("defillama", 1), r("coingecko", 0.95, 3_600_000)], now)).toBeNull();
    expect(pegOf([r("pools", 1), r("defillama", 1), r("coingecko", 0.95, PEG_VETO_AGE_MS + 1)], now)).not.toBeNull();
    expect(pegOf([r("pools", 1), r("defillama", 1), r("defillama", 0.95, 3_600_000)], now)).not.toBeNull();
    expect(pegOf([r("pools", 1), r("defillama", Number.NaN)], now)).toBeNull();
    expect(pegOf([r("pools", 1), r("defillama", 1, -1)], now)).toBeNull();
  });
});

describe("netting in the books keeps every unit, whatever the debts (property)", () => {
  type Lane = "sol" | "bnb" | "eth";
  const LANES: Lane[] = ["sol", "bnb", "eth"];
  const CHAIN: Record<Lane, ChainKey> = { sol: "solana", bnb: "bsc", eth: "ethereum" };
  const DECIMALS: Record<Lane, number> = { sol: 6, bnb: 18, eth: 6 };
  let w: DirectWorld;
  beforeAll(async () => {
    w = await directWorld({ solBps: 5_000, bnbBps: 3_000, ethBps: 2_000 });
  });
  afterAll(() => w.rig.close());
  const store = () => w.rig.app.store;
  const walletOf = (lane: Lane) => (lane === "sol" ? w.sol : lane === "bnb" ? w.bnb : w.eth!);
  const laneOf = (walletId: string): Lane => LANES.find((l) => walletOf(l).id === walletId)!;

  interface Row {
    id: string;
    wallet_id: string;
    asset: string;
    amount: string;
    deposit_id: string | null;
    batch_id: string | null;
    reserved_for: string | null;
    lane: string | null;
    simulated: number;
    transferred_from: string | null;
  }
  const rows = () =>
    store()
      .db.prepare(
        "SELECT id, wallet_id, asset, amount, deposit_id, batch_id, reserved_for, reserved_for_lane lane, simulated, transferred_from FROM credits WHERE strategy_id = ? ORDER BY rowid",
      )
      .all(w.strategy.id) as unknown as Row[];
  /** Face value in 1e-18 dollars: the one unit every chain's coins add up in exactly. */
  const face = (r: Row) => BigInt(r.amount) * 10n ** BigInt(18 - DECIMALS[laneOf(r.wallet_id)]);
  const isOwed = (r: Row) => r.batch_id === null && r.reserved_for === null && r.lane !== null && r.lane !== "cash" && !r.lane.startsWith("released:");
  const sumBy = (list: Row[], keyOf: (r: Row) => string, amountOf: (r: Row) => bigint = (r) => BigInt(r.amount)) => {
    const out: Record<string, string> = {};
    for (const r of list) out[keyOf(r)] = (BigInt(out[keyOf(r)] ?? "0") + amountOf(r)).toString();
    return out;
  };
  /** Per lane and kind of money: what it owes others, what others owe it. */
  const positions = (list: Row[], perCoin: boolean) => {
    const out: Record<string, { owes: bigint; owed: bigint; debts: number }> = {};
    const at = (key: string) => {
      out[key] ??= { owes: 0n, owed: 0n, debts: 0 };
      return out[key];
    };
    const coinOf = (r: Row) => (perCoin ? (r.asset === stable(CHAIN[laneOf(r.wallet_id)], "USDT") ? ":USDT" : ":USDC") : "");
    const groups = sumBy(list.filter(isOwed), (r) => `${r.wallet_id}|${r.asset}|${r.lane}|${r.simulated}`, face);
    for (const r of list.filter(isOwed)) {
      at(`${CHAIN[laneOf(r.wallet_id)]}:${r.simulated}${coinOf(r)}`).owes += face(r);
      at(`${r.lane}:${r.simulated}${coinOf(r)}`).owed += face(r);
    }
    // A debt is one a transfer could carry: a millionth of a dollar or more.
    for (const [key, sum] of Object.entries(groups)) if (BigInt(sum) >= 10n ** 12n) at(`${key.split("|")[3]}:count`).debts++;
    return out;
  };

  it("300 random books over three lanes, two coins, 6 and 18 decimals, real and test money", { timeout: 300_000 }, async () => {
    const r = rng(20261225);
    let nettedRuns = 0;
    let acrossRuns = 0;
    for (let run = 0; run < 300; run++) {
      store().db.prepare("DELETE FROM credits WHERE strategy_id = ?").run(w.strategy.id);
      // Deposits split by the planner (one credit per lane each), and debts of other origins beside them.
      const many = 1 + r.int(7);
      for (let n = 0; n < many; n++) {
        const lane = r.pick(LANES);
        const usd = r.pick([0.5, 2, 5, 10, 33.33, 100]) * (1 + r.int(3));
        w.deposit(lane, usd, { coin: r.pick(["USDT", "USDC"] as const), simulated: r.next() < 0.15 });
      }
      for (let n = r.int(4); n > 0; n--) {
        const from = r.pick(LANES);
        const to = r.pick(LANES.filter((l) => l !== from));
        // 18 decimals carry digits below a millionth of a dollar: they must stay owed, never be given to 6.
        const dust = DECIMALS[from] === 18 ? BigInt(r.int(1_000_000)) * 1_000_000n + BigInt(r.int(1_000_000)) : 0n;
        store().addCredit({
          strategyId: w.strategy.id,
          walletId: walletOf(from).id,
          depositId: null,
          asset: stable(CHAIN[from], r.pick(["USDT", "USDC"] as const)),
          amount: (BigInt(1 + r.int(20_000_000)) * 10n ** BigInt(DECIMALS[from] - 6) + dust).toString(),
          reservedForLane: CHAIN[to],
          simulated: r.next() < 0.15,
          // Some are refunds: found by their transfer, whole or not at all.
          ...(r.next() < 0.25 ? { transferredFrom: `t${run}-${n}` } : {}),
        });
      }
      // Some money is not the netting's to touch: in a transfer, in a batch, kept for a token.
      for (const c of rows().filter(() => r.next() < 0.12)) {
        const how = r.int(3);
        if (how === 0) store().db.prepare("UPDATE credits SET batch_id = 'lane:busy' WHERE id = ?").run(c.id);
        else if (how === 1) store().db.prepare("UPDATE credits SET batch_id = 'batch-1' WHERE id = ?").run(c.id);
        else store().db.prepare("UPDATE credits SET reserved_for = 'token' WHERE id = ?").run(c.id);
      }
      const across = r.next() < 0.6;
      const off = r.next() < 0.15 ? r.pick(LANES) : null;
      const readAt = Date.now() - 1_000;
      // Prices inside the band and, now and then, one coin outside it or without a price.
      const price = Object.fromEntries(LANES.map((l) => [CHAIN[l], 1 + (r.next() - 0.5) * (r.next() < 0.1 ? 0.01 : 0.002)]));
      const pegs: PegReader = (chain) => (!across || (off && CHAIN[off] === chain) ? null : { usd: price[chain]!, readAt });

      const before = rows();
      const netted = netDebts(store(), store().getStrategy(w.strategy.id)!, pegs);
      const after = rows();
      const label = `run ${run}`;

      // 1. Every unit where it was: per wallet, coin and kind of money, and per deposit.
      expect(
        sumBy(after, (c) => `${c.wallet_id}|${c.asset}|${c.simulated}`),
        label,
      ).toEqual(sumBy(before, (c) => `${c.wallet_id}|${c.asset}|${c.simulated}`));
      const perDeposit = (list: Row[]) =>
        sumBy(
          list.filter((c) => c.deposit_id),
          (c) => `${c.deposit_id}|${c.wallet_id}|${c.asset}`,
        );
      expect(perDeposit(after), label).toEqual(perDeposit(before));
      // 2. What is in a transfer, in a batch or kept for a token is as it was, row for row.
      const busy = (list: Row[]) => list.filter((c) => c.batch_id !== null || c.reserved_for !== null);
      expect(busy(after), label).toEqual(busy(before));
      // 3. A refund is still owed to the lane it was owed to, or free where it sits; never owed elsewhere.
      for (const c of before.filter((x) => x.transferred_from)) {
        const now = after.find((x) => x.id === c.id)!;
        expect(now.amount, label).toBe(c.amount);
        expect(now.lane === c.lane || now.lane?.startsWith(`released:${c.lane}`), label).toBe(true);
      }
      // 4. Each lane's balance of owing and owed is what it was, per kind of money, to the unit; nobody owes or is owed more.
      const [was, is] = [positions(before, false), positions(after, false)];
      for (const key of new Set([...Object.keys(was), ...Object.keys(is)])) {
        const [a, b] = [was[key] ?? { owes: 0n, owed: 0n, debts: 0 }, is[key] ?? { owes: 0n, owed: 0n, debts: 0 }];
        expect(b.owes - b.owed, `${label} ${key}`).toBe(a.owes - a.owed);
        expect(b.owes <= a.owes && b.owed <= a.owed, `${label} ${key}`).toBe(true);
        // 5. Never more debts than before.
        expect(b.debts, `${label} ${key}`).toBeLessThanOrEqual(a.debts);
      }
      // 6. Without prices, each coin's balances are what they were: no value passed from one coin to the other.
      if (!across) {
        const [wasCoin, isCoin] = [positions(before, true), positions(after, true)];
        for (const key of Object.keys(wasCoin))
          expect((isCoin[key]?.owes ?? 0n) - (isCoin[key]?.owed ?? 0n), `${label} ${key}`).toBe(wasCoin[key]!.owes - wasCoin[key]!.owed);
      }
      // 7. A deposit still has one credit per lane (the guard against crediting a part twice), and no credit is empty or negative.
      const slots = after.filter((c) => c.deposit_id).map((c) => `${c.deposit_id}|${c.lane}`);
      expect(new Set(slots).size, label).toBe(slots.length);
      expect(
        after.every((c) => BigInt(c.amount) > 0n),
        label,
      ).toBe(true);
      // 8. Done once: a second look finds nothing.
      expect(netDebts(store(), store().getStrategy(w.strategy.id)!, pegs), label).toEqual([]);
      expect(rows(), label).toEqual(after);

      if (netted.length > 0) nettedRuns++;
      if (netted.some((n) => n.coins[0] !== n.coins[1])) acrossRuns++;
    }
    // The property was not held by doing nothing.
    expect(nettedRuns).toBeGreaterThan(150);
    expect(acrossRuns).toBeGreaterThan(40);
    store().db.prepare("DELETE FROM credits WHERE strategy_id = ? AND (batch_id IS NOT NULL OR reserved_for IS NOT NULL)").run(w.strategy.id);
    expect(await booksOf(w)).toEqual({ balanced: true, unexplained: [] });
  });
});
