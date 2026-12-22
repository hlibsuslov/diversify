import { randomUUID } from "node:crypto";
import { StableCoin, laneCoinAddress, type ChainKey } from "@diversify/shared";
import { relayStable } from "../chains/relay/contracts.ts";
import { RELEASED_LANE, type Store, type StrategyRow } from "../db/store.ts";
import { isRelayChain } from "./bridge-relay.ts";
import { owedGroups, type Group } from "./lane-waits.ts";

/**
 * Opposite debts of two lanes, settled in the books (docs/CHAIN_LANES.md). A deposit on Solana owes BNB Smart Chain its share, a deposit
 * on BNB Smart Chain owes Solana its: moving both pays two fees to end where a smaller move, or none, would. The part both owe each
 * other is given back to the lane it already sits on, and only the difference is left owed. Nothing moves on any chain.
 *
 * It never makes or loses a unit: every amount stays on its wallet, in its coin. Only the same coin is netted (USDT against USDT): USDT and
 * USDC differ by a fraction of a percent, so netting them would move value between lanes unasked. BNB Smart Chain's coins have 18
 * decimals and Solana's 6, so the netted sum is a whole number of the coarser unit; the rest stays owed. Real and test money never meet.
 * Pairs only: a debt that runs in a circle over three chains is left to the transfers.
 */

export interface Netted {
  coin: StableCoin;
  between: [ChainKey, ChainKey];
  usd: number;
  simulated: boolean;
}

/** One group's side of a pair: the credits given back whole, and at most one given back in part. */
interface Pick {
  whole: string[];
  part: { id: string; amount: bigint } | null;
  sum: bigint;
}

/**
 * Up to `target` of a group's credits, in the group's units, no more. A credit that is the only one of its kind (a refund, a withdrawal's
 * change, a conversion's output, what an API key put in) is taken whole or not at all: the books find it by where it came from.
 */
function pickUpTo(store: Store, g: Group, target: bigint): Pick {
  const single = store.db.prepare(
    `SELECT 1 FROM credits c WHERE c.id = ? AND (c.source_execution_id IS NOT NULL OR c.converted_from IS NOT NULL OR c.transferred_from IS NOT NULL
     OR EXISTS (SELECT 1 FROM key_funding k WHERE k.credit_id = c.id))`,
  );
  const rows = g.credits.map((c) => ({ id: c.id, amount: BigInt(c.amount), single: single.get(c.id) !== undefined }));
  const out: Pick = { whole: [], part: null, sum: 0n };
  // Those that can't be split first, while there is most room for them.
  for (const r of [...rows.filter((x) => x.single), ...rows.filter((x) => !x.single)]) {
    const room = target - out.sum;
    if (room === 0n) break;
    if (r.amount <= room) out.whole.push(r.id);
    else if (r.single) continue;
    else out.part = { id: r.id, amount: room };
    out.sum += r.amount <= room ? r.amount : room;
  }
  return out;
}

/** Gives the picked credits back to the lane they sit on; a part becomes a credit of its own beside what stays owed. */
function giveBack(store: Store, pick: Pick, toChain: ChainKey): void {
  // A label of its own: one deposit may be given back in several parts, and its credits are told apart by it (credits_deposit).
  const label = () => `${RELEASED_LANE}${toChain}:${randomUUID().slice(0, 8)}`;
  const free = store.db.prepare("UPDATE credits SET reserved_for_lane = ? WHERE id = ? AND batch_id IS NULL AND reserved_for_lane = ?");
  for (const id of pick.whole) if (free.run(label(), id, toChain).changes !== 1) throw new Error("A credit changed while debts were netted");
  if (!pick.part) return;
  const { id, amount } = pick.part;
  const row = store.db.prepare("SELECT amount FROM credits WHERE id = ? AND batch_id IS NULL AND reserved_for_lane = ?").get(id, toChain) as
    | { amount: string }
    | undefined;
  if (!row || BigInt(row.amount) <= amount) throw new Error("A credit changed while debts were netted");
  store.db.prepare("UPDATE credits SET amount = ? WHERE id = ?").run((BigInt(row.amount) - amount).toString(), id);
  store.db
    .prepare(
      `INSERT INTO credits (id, strategy_id, wallet_id, deposit_id, asset, amount, note, simulated, source_batch_id, source_strategy_id, reserved_for_lane, created_at)
       SELECT ?, strategy_id, wallet_id, deposit_id, asset, ?, note, simulated, source_batch_id, source_strategy_id, ?, created_at FROM credits WHERE id = ?`,
    )
    .run(randomUUID(), amount.toString(), label(), id);
}

/** Nets every pair of opposite debts of one strategy, in one transaction. */
export function netOppositeDebts(store: Store, s: StrategyRow): Netted[] {
  if (!s.laneTransfers) return [];
  return store.transaction(() => {
    const lanes = store.lanesOf(s);
    const chainOf = (g: Group) => lanes.find((l) => l.walletId === g.walletId)?.chain ?? null;
    const coinOf = (chain: ChainKey, asset: string) => StableCoin.options.find((c) => laneCoinAddress(chain, c) === asset) ?? null;
    const groups = owedGroups(store, s);
    const out: Netted[] = [];
    for (const [i, a] of groups.entries()) {
      const from = chainOf(a);
      const coin = from && coinOf(from, a.asset);
      if (!from || !coin) continue;
      const b = groups
        .slice(i + 1)
        .find((x) => chainOf(x) === a.toChain && x.toChain === from && x.simulated === a.simulated && coinOf(a.toChain, x.asset) === coin);
      const decA = isRelayChain(from) ? relayStable(from, a.asset)?.decimals : undefined;
      const decB = b && isRelayChain(a.toChain) ? relayStable(a.toChain, b.asset)?.decimals : undefined;
      if (!b || decA === undefined || decB === undefined) continue;
      // Both sums in the coarser of the two units, rounded down.
      const common = Math.min(decA, decB);
      const [stepA, stepB] = [10n ** BigInt(decA - common), 10n ** BigInt(decB - common)];
      const [owedA, owedB] = [a.amount / stepA, b.amount / stepB];
      let net = owedA < owedB ? owedA : owedB;
      // A credit that can't be split may leave one side short: both then settle for what the shorter one can give.
      for (;;) {
        const [x, y] = [pickUpTo(store, a, net * stepA), pickUpTo(store, b, net * stepB)];
        const [gotA, gotB] = [x.sum / stepA, y.sum / stepB];
        const got = gotA < gotB ? gotA : gotB;
        if (got === 0n) break;
        if (got < net) {
          net = got;
          continue;
        }
        giveBack(store, x, a.toChain);
        giveBack(store, y, from);
        out.push({ coin, between: [from, a.toChain], usd: Number(net) / 10 ** common, simulated: a.simulated });
        break;
      }
    }
    return out;
  });
}
