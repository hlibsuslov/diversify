import { randomUUID } from "node:crypto";
import {
  CHAINS,
  nextNetting,
  pegHolds,
  StableCoin,
  stepKey,
  laneCoinAddress,
  type ChainKey,
  type LaneDebt,
  type NettingStep,
  type PegPrice,
} from "@diversify/shared";
import { relayStable } from "../chains/relay/contracts.ts";
import { type CreditRow, RELEASED_LANE, type Store, type StrategyRow } from "../db/store.ts";
import { isRelayChain } from "./bridge-relay.ts";
import { owedGroups, type Group } from "./lane-waits.ts";
import { strategyChains } from "./lanes.ts";

/**
 * Debts between a strategy's lanes, settled in the books (docs/CHAIN_LANES.md, ADR 0028). A deposit on Solana owes BNB Smart Chain its
 * share, a deposit on BNB Smart Chain owes Solana its: moving both pays two fees to end where a smaller move, or none, would. A lane
 * that holds money for a second lane while a third holds money for it keeps its own, and the third lane's debt is pointed at the
 * second; when the third is the second, both keep their own. Nothing moves on any chain and nothing is signed.
 *
 * It never makes or loses a unit: every amount stays on its wallet, in its coin, with its deposit. Which debts cancel is decided by
 * `nextNetting` (shared), one step at a time: the same coin always, USDT against USDC only while `pegs` shows both inside the band.
 * Sums are whole millionths of a dollar at face value (BNB Smart Chain's coins have 18 decimals, the others 6); the rest stays owed.
 * Real and test money never meet. Only open credits owed to a lane are read: nothing in a transfer, a batch, kept for a token or set
 * aside is touched.
 */

export interface Netted {
  kind: NettingStep["kind"];
  /** pair: the two lanes. chain: the lane that owed, the lane that keeps its own, the lane now owed. */
  lanes: ChainKey[];
  /** The coin of the debt that was owed to the middle lane, and of the money it keeps. */
  coins: [StableCoin, StableCoin];
  usd: number;
  simulated: boolean;
}

/** A coin's believed price on a chain, or null when none can be trusted now. */
export type PegReader = (chain: ChainKey, asset: string) => PegPrice | null;

const MICRO_DECIMALS = 6;
/** More steps than any real book needs: each one is whole by itself, so stopping here loses nothing. */
const MAX_STEPS = 500;
const CHANGED = "A credit changed while debts were netted";

/** One group of owed credits as a debt: its lanes, its coin and what a millionth of a dollar is in its units. */
interface Side {
  g: Group;
  from: ChainKey;
  coin: StableCoin;
  unit: bigint;
}

function sidesOf(store: Store, s: StrategyRow, simulated: boolean): Map<string, Side> {
  // The chains its baskets have now, read with the books: a debt of or to a lane that left is not netted (the funder frees it).
  const chains = strategyChains(store, s);
  const lanes = store.lanesOf(s).filter((l) => chains.includes(l.chain));
  const out = new Map<string, Side>();
  for (const g of owedGroups(store, s)) {
    const from = lanes.find((l) => l.walletId === g.walletId)?.chain;
    if (g.simulated !== simulated || !from || from === g.toChain || !lanes.some((l) => l.chain === g.toChain)) continue;
    const coin = StableCoin.options.find((c) => laneCoinAddress(from, c) === g.asset);
    const decimals = isRelayChain(from) ? relayStable(from, g.asset)?.decimals : undefined;
    if (!coin || decimals === undefined || decimals < MICRO_DECIMALS) continue;
    out.set(g.key, { g, from, coin, unit: 10n ** BigInt(decimals - MICRO_DECIMALS) });
  }
  return out;
}

const debtsOf = (sides: Map<string, Side>): LaneDebt[] =>
  [...sides.values()].map((x) => ({ key: x.g.key, from: x.from, to: x.g.toChain, coin: x.coin, micros: x.g.amount / x.unit }));

/** The credits given back or pointed elsewhere whole, and at most one in part. */
interface Pick {
  whole: string[];
  part: { id: string; amount: bigint } | null;
  sum: bigint;
}

/** Whether a credit is the only one of its kind, which the books find by where it came from: it is never cut or joined to another. */
export const isSingle = (store: Store, id: string): boolean =>
  store.db
    .prepare(
      `SELECT 1 FROM credits c WHERE c.id = ? AND (c.source_execution_id IS NOT NULL OR c.converted_from IS NOT NULL OR c.transferred_from IS NOT NULL
       OR EXISTS (SELECT 1 FROM key_funding k WHERE k.credit_id = c.id))`,
    )
    .get(id) !== undefined;

/** Whether the deposit's one part for `lane` exists and is no longer open to join, so no more of the deposit can be owed to that lane. */
export const isShut = (store: Store, c: CreditRow, lane: ChainKey): boolean =>
  c.depositId !== null &&
  store.db
    .prepare(
      `SELECT 1 FROM credits c WHERE c.deposit_id = ? AND c.strategy_id = ? AND c.reserved_for_lane = ?
       AND (c.batch_id IS NOT NULL OR c.reserved_for IS NOT NULL OR c.wallet_id != ? OR c.asset != ?)`,
    )
    .get(c.depositId, c.strategyId, lane, c.walletId, c.asset) !== undefined;

/**
 * Up to `target` of a group's credits, in the group's units, no more. A credit that is the only one of its kind (a refund, a withdrawal's
 * change, a conversion's output, what an API key put in) is taken whole or not at all: the books find it by where it came from.
 * `pointAt`: the credits are to be owed to this lane instead. One of a kind is then left out, and so is a part of a deposit whose
 * part for that lane is no longer open to join (a deposit has one credit per lane).
 */
function pickUpTo(store: Store, g: Group, target: bigint, pointAt?: ChainKey): Pick {
  const rows = g.credits
    .map((c) => ({ c, amount: BigInt(c.amount), single: isSingle(store, c.id) }))
    .filter((r) => !pointAt || (!r.single && !isShut(store, r.c, pointAt)));
  const out: Pick = { whole: [], part: null, sum: 0n };
  // Those that can't be split first, while there is most room for them.
  for (const r of [...rows.filter((x) => x.single), ...rows.filter((x) => !x.single)]) {
    const room = target - out.sum;
    if (room === 0n) break;
    if (r.amount <= room) out.whole.push(r.c.id);
    else if (r.single) continue;
    else out.part = { id: r.c.id, amount: room };
    out.sum += r.amount <= room ? r.amount : room;
  }
  return out;
}

/** Takes `amount` off an open credit reserved as `lane` (null: its own lane's) and writes it as a credit of its own beside it, under `as`. */
function splitOff(store: Store, id: string, amount: bigint, lane: string | null, as: string): void {
  const row = store.db.prepare("SELECT amount FROM credits WHERE id = ? AND batch_id IS NULL AND reserved_for_lane IS ?").get(id, lane) as
    | { amount: string }
    | undefined;
  if (!row || BigInt(row.amount) <= amount) throw new Error(CHANGED);
  store.db.prepare("UPDATE credits SET amount = ? WHERE id = ?").run((BigInt(row.amount) - amount).toString(), id);
  store.db
    .prepare(
      `INSERT INTO credits (id, strategy_id, wallet_id, deposit_id, asset, amount, note, simulated, source_batch_id, source_strategy_id, reserved_for_lane, created_at)
       SELECT ?, strategy_id, wallet_id, deposit_id, asset, ?, note, simulated, source_batch_id, source_strategy_id, ?, created_at FROM credits WHERE id = ?`,
    )
    .run(randomUUID(), amount.toString(), as, id);
}

/** Gives the picked credits back to the lane they sit on; a part becomes a credit of its own beside what stays owed. */
function giveBack(store: Store, pick: Pick, toChain: ChainKey): void {
  // A label of its own: one deposit may be given back in several parts, and its credits are told apart by it (credits_deposit).
  const label = () => `${RELEASED_LANE}${toChain}:${randomUUID().slice(0, 8)}`;
  const free = store.db.prepare("UPDATE credits SET reserved_for_lane = ? WHERE id = ? AND batch_id IS NULL AND reserved_for_lane = ?");
  for (const id of pick.whole) if (free.run(label(), id, toChain).changes !== 1) throw new Error(CHANGED);
  if (pick.part) splitOff(store, pick.part.id, pick.part.amount, toChain, label());
}

/**
 * Makes one credit, or `part` of it, owed to `to` instead of `from` (as stored: null or `released:` is its own lane's). A deposit has one credit per lane, so where it already has an
 * open one for `to` the money joins that one; nothing but the lane it is owed to changes.
 */
export function pointAt(store: Store, id: string, part: bigint | null, from: string | null, to: ChainKey): void {
  const c = store.db
    .prepare("SELECT amount, deposit_id, strategy_id FROM credits WHERE id = ? AND batch_id IS NULL AND reserved_for IS NULL AND reserved_for_lane IS ?")
    .get(id, from) as { amount: string; deposit_id: string | null; strategy_id: string } | undefined;
  if (!c || (part !== null && BigInt(c.amount) <= part)) throw new Error(CHANGED);
  const joins = c.deposit_id
    ? (store.db
        .prepare(
          "SELECT id, amount FROM credits WHERE deposit_id = ? AND strategy_id = ? AND reserved_for_lane = ? AND batch_id IS NULL AND reserved_for IS NULL",
        )
        .get(c.deposit_id, c.strategy_id, to) as { id: string; amount: string } | undefined)
    : undefined;
  if (!joins) {
    if (part !== null) {
      splitOff(store, id, part, from, to);
      return;
    }
    const moved = store.db.prepare("UPDATE credits SET reserved_for_lane = ? WHERE id = ? AND batch_id IS NULL AND reserved_for_lane IS ?").run(to, id, from);
    if (moved.changes !== 1) throw new Error(CHANGED);
    return;
  }
  const amount = part ?? BigInt(c.amount);
  const grown = store.db.prepare("UPDATE credits SET amount = ? WHERE id = ? AND batch_id IS NULL AND amount = ?");
  if (grown.run((BigInt(joins.amount) + amount).toString(), joins.id, joins.amount).changes !== 1) throw new Error(CHANGED);
  const rest = BigInt(c.amount) - amount;
  const left =
    rest === 0n
      ? store.db.prepare("DELETE FROM credits WHERE id = ? AND batch_id IS NULL AND amount = ?").run(id, c.amount)
      : store.db.prepare("UPDATE credits SET amount = ? WHERE id = ? AND batch_id IS NULL AND amount = ?").run(rest.toString(), id, c.amount);
  if (left.changes !== 1) throw new Error(CHANGED);
}

/**
 * Makes one step in the books, for as much of it as the credits allow: one that can't be split may leave a side short, and both then
 * settle for what the shorter one can give. Returns what was netted, in millionths of a dollar; 0 when nothing could be.
 * `onward`: the debt a chain would point on has one to join.
 */
function applyStep(store: Store, passes: Side, keeps: Side, step: NettingStep, onward: boolean): bigint {
  let want = step.micros;
  for (;;) {
    const kept = pickUpTo(store, keeps.g, want * keeps.unit);
    const passed = pickUpTo(store, passes.g, want * passes.unit, step.kind === "chain" ? keeps.g.toChain : undefined);
    const [gotKept, gotPassed] = [kept.sum / keeps.unit, passed.sum / passes.unit];
    const got = gotKept < gotPassed ? gotKept : gotPassed;
    if (got === 0n) return 0n;
    if (got < want) {
      // A debt is pointed on only in place of one that ends: a part of it would leave three debts where there were two.
      if (step.kind === "chain" && !onward) return 0n;
      want = got;
      continue;
    }
    giveBack(store, kept, keeps.g.toChain);
    if (step.kind === "pair") giveBack(store, passed, passes.g.toChain);
    else {
      for (const id of passed.whole) pointAt(store, id, null, passes.g.toChain, keeps.g.toChain);
      if (passed.part) pointAt(store, passed.part.id, passed.part.amount, passes.g.toChain, keeps.g.toChain);
    }
    return got;
  }
}

/** Nets one kind of money (real, or test) until no two debts meet. */
function netKind(store: Store, s: StrategyRow, simulated: boolean, pegs: PegReader, now: number): Netted[] {
  const out: Netted[] = [];
  const tried = new Set<string>();
  for (let n = 0; n < MAX_STEPS; n++) {
    const sides = sidesOf(store, s, simulated);
    const peg = (key: string) => pegs(sides.get(key)!.from, sides.get(key)!.g.asset);
    const step = nextNetting(debtsOf(sides), { tried, sameValue: (a, b) => pegHolds(peg(a.key), peg(b.key), now) });
    if (!step) break;
    const [passes, keeps] = [sides.get(step.passes)!, sides.get(step.keeps)!];
    // Whether the first lane already owes the third in this coin: the debt pointed on then joins one that exists.
    const onward = [...sides.values()].some(
      (x) => x.g.walletId === passes.g.walletId && x.g.asset === passes.g.asset && x.g.toChain === keeps.g.toChain && x.g.amount >= x.unit,
    );
    const got = applyStep(store, passes, keeps, step, onward);
    if (got === 0n) {
      tried.add(stepKey(step));
      continue;
    }
    // The books changed: a step they could not make before may be one they can make now.
    tried.clear();
    const lanes = step.kind === "pair" ? [passes.from, keeps.from] : [passes.from, keeps.from, keeps.g.toChain];
    out.push({ kind: step.kind, lanes, coins: [passes.coin, keeps.coin], usd: Number(got) / 10 ** MICRO_DECIMALS, simulated });
  }
  return out;
}

/** Nets the debts between one strategy's lanes, in one transaction. `pegs`: left out, only the same coin is netted. */
export function netDebts(store: Store, s: StrategyRow, pegs: PegReader = () => null, now = Date.now()): Netted[] {
  if (!s.laneTransfers) return [];
  return store.transaction(() => [false, true].flatMap((simulated) => netKind(store, s, simulated, pegs, now)));
}

/** The coins whose prices a netting across coins would rest on: those of two debts in different coins that meet in a lane. */
export function pegsToRead(store: Store, s: StrategyRow): { chain: ChainKey; asset: string }[] {
  const out = new Map<string, { chain: ChainKey; asset: string }>();
  for (const simulated of [false, true]) {
    const sides = [...sidesOf(store, s, simulated).values()];
    for (const a of sides)
      for (const b of sides)
        if (a.coin !== b.coin && a.g.toChain === b.from) for (const x of [a, b]) out.set(`${x.from}:${x.g.asset}`, { chain: x.from, asset: x.g.asset });
  }
  return [...out.values()];
}

/** What a netting did, for the activity log: who kept what, and which debt now goes where. */
export function nettedText(name: string, n: Netted): string {
  const [a, b, c] = n.lanes.map((chain) => CHAINS[chain].name);
  const usd = `$${n.usd.toFixed(2)}`;
  const [owed, kept] = n.coins;
  if (n.kind === "chain") return `${name}: ${b} keeps ${usd} in ${kept} it owed ${c}; ${a} now owes ${c} its ${usd} in ${owed}`;
  if (owed === kept) return `${name}: ${a} and ${b} owed each other ${usd} in ${owed}; each keeps its own`;
  return `${name}: ${a} owed ${b} ${usd} in ${owed} and was owed it in ${kept}; each keeps its own`;
}
