import { NATIVE, type BridgeState, type ChainKey } from "@diversify/shared";
import type { ExecutionRow, Store } from "../db/store.ts";
import { conversionFor } from "./conversion.ts";
import { type BatchUse, type LaneMove, piecesOf, type Share } from "./deposit-split.ts";
import { ACTIVE, batchCashKept } from "./reconcile.ts";
import { isPotFunded, potAmount, spendState, unbackedAmount } from "./settlement.ts";
import {
  committedFeeOf,
  committedOf,
  withdrawChangeKey,
  withdrawFeeChangeKey,
  withdrawFeeRefundKey,
  withdrawFeeReturnKey,
  withdrawReturnKey,
} from "./withdrawals.ts";

/**
 * What finally happened to money a deposit brought: a buy that didn't go through gives its money back as a new credit, a transfer arrives
 * as one, a conversion pays one out, and what counts is what became of that credit. This follows them to the end: every credit
 * reachable from the deposits, read once, in a fixed number of reads whatever the page or the length of the trail.
 *
 * Money in a batch is one pot, so each credit that went in shares in everything the batch did, in proportion. Where a link is missing
 * the money is `untraced`, never "waiting".
 */
export interface MoneyTrail {
  /** What a batch did with the money it took in one asset. */
  batch(batchId: string, asset: string): BatchUse;
  transfer(transferId: string): LaneMove | null;
  /** What became of a credit a withdrawal took, where some of it came back; null when all of it went. */
  withdrawn(creditId: string): Share[] | null;
}

interface TrailCredit {
  id: string;
  amount: string;
  asset: string;
  chain: ChainKey;
  wallet_id: string;
  batch_id: string | null;
  reserved_for_lane: string | null;
  source_execution_id: string | null;
  source_batch_id: string | null;
  converted_from: string | null;
  transferred_from: string | null;
}

/** One credit's money in parts, whatever its amount: fine enough that no rounding shows in 18 decimals. */
const WHOLE = 10n ** 30n;

function grouped<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) out.set(keyOf(item), [...(out.get(keyOf(item)) ?? []), item]);
  return out;
}

const REACHED = `WITH RECURSIVE seen(id, batch) AS (
    SELECT id, batch_id FROM credits WHERE deposit_id IN (SELECT value FROM json_each(?))
    UNION SELECT n.id, n.batch_id FROM seen s JOIN credits n ON n.source_batch_id = s.batch
    UNION SELECT n.id, n.batch_id FROM seen s JOIN executions e ON e.batch_id = s.batch JOIN credits n ON n.source_execution_id = e.id
    UNION SELECT n.id, n.batch_id FROM seen s JOIN credits n ON n.transferred_from = substr(s.batch, 6) WHERE s.batch LIKE 'lane:%'
    UNION SELECT n.id, n.batch_id FROM seen s JOIN credits n ON n.source_execution_id IN (
      'withdraw-change:' || substr(s.batch, instr(s.batch, ':') + 1), 'withdraw-return:' || substr(s.batch, instr(s.batch, ':') + 1),
      'withdraw-fee-change:' || substr(s.batch, instr(s.batch, ':') + 1), 'withdraw-fee-return:' || substr(s.batch, instr(s.batch, ':') + 1),
      'withdraw-fee-refund:' || substr(s.batch, instr(s.batch, ':') + 1)
    ) WHERE s.batch LIKE 'withdraw%'
  )
  SELECT c.id, c.amount, c.asset, w.chain, c.wallet_id, c.batch_id, c.reserved_for_lane, c.source_execution_id, c.source_batch_id, c.converted_from,
    c.transferred_from
  FROM seen JOIN credits c ON c.id = seen.id JOIN wallets w ON w.id = c.wallet_id`;

export function moneyTrail(store: Store, depositIds: readonly string[]): MoneyTrail {
  const credits = store.db.prepare(REACHED).all(JSON.stringify(depositIds)) as unknown as TrailCredit[];
  const byId = new Map(credits.map((c) => [c.id, c]));
  const bySource = new Map(credits.flatMap((c) => (c.source_execution_id ? [[c.source_execution_id, c] as const] : [])));
  const byConversion = new Map(credits.flatMap((c) => (c.converted_from ? [[c.converted_from, c] as const] : [])));
  const byTransfer = new Map(credits.flatMap((c) => (c.transferred_from ? [[c.transferred_from, c] as const] : [])));

  const taken = [...new Set(credits.flatMap((c) => c.batch_id ?? []))];
  const batchIds = taken.filter((b) => !b.includes(":"));
  const idsOf = (prefix: string) => taken.filter((b) => b.startsWith(prefix)).map((b) => b.slice(b.indexOf(":") + 1));
  const spentRows = store.db
    .prepare("SELECT batch_id, asset, amount FROM credits WHERE batch_id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify(batchIds)) as { batch_id: string; asset: string; amount: string }[];
  const spent = new Map<string, bigint>();
  for (const r of spentRows) spent.set(`${r.batch_id}:${r.asset}`, (spent.get(`${r.batch_id}:${r.asset}`) ?? 0n) + BigInt(r.amount));
  const buys = grouped(store.executionsOfBatches(batchIds).filter(isPotFunded), (e) => `${e.batchId}:${e.assetIn}`);
  const keptBack = grouped(
    credits.filter((c) => c.source_batch_id && !c.source_execution_id && !c.converted_from),
    (c) => `${c.source_batch_id}:${c.asset}`,
  );
  const cash = new Map(store.batchPlans(batchIds).map((b) => [b.id, batchCashKept(b.plan, b.chain)]));
  const ops = new Map(
    (
      store.db.prepare("SELECT id, state, dest_wallet_id FROM bridge_ops WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(idsOf("lane:"))) as {
        id: string;
        state: BridgeState;
        dest_wallet_id: string;
      }[]
    ).map((o) => [o.id, o]),
  );
  const partials = new Map<string, { used: bigint; change?: TrailCredit; back?: TrailCredit }>();
  /** What a withdrawal didn't need of the coin it kept for its fee, given back as one credit, and all the coin it took. */
  const refunds = new Map<string, { back: TrailCredit; pool: bigint }>();
  for (const e of store.executionsByIds(idsOf("withdraw"))) {
    const back = bySource.get(withdrawFeeRefundKey(e.id));
    const coin = e.assetIn === NATIVE ? committedOf(e) : committedFeeOf(e);
    if (back && coin) refunds.set(e.id, { back, pool: BigInt(coin.amount) });
    for (const [take, change, back] of [
      [committedOf(e), withdrawChangeKey(e.id), withdrawReturnKey(e.id)],
      [committedFeeOf(e), withdrawFeeChangeKey(e.id), withdrawFeeReturnKey(e.id)],
    ] as const)
      if (take?.partial) partials.set(take.partial.creditId, { used: BigInt(take.partial.used), change: bySource.get(change), back: bySource.get(back) });
  }

  const lost = (amount: bigint): Share => ({ status: "untraced", amount });

  type StillOpen = "returned" | "scheduled" | "arrived" | "refunded";
  /** What became of a credit that came out of a buy, a batch, a conversion or a transfer: shares of WHOLE. */
  const fates = new Map<string, Share[]>();
  /** Credits whose fate was asked for before it was known. */
  let missing: [TrailCredit, StillOpen][] = [];
  const solving = new Set<string>();
  const fateOf = (c: TrailCredit | undefined, stillOpen: StillOpen): Share[] => {
    if (!c) return [lost(WHOLE)];
    const known = fates.get(c.id);
    if (known) return known;
    // Asked by what came out of it: a loop, which the books don't have, ends here.
    if (!solving.has(c.id)) missing.push([c, stillOpen]);
    return [lost(WHOLE)];
  };
  const readFate = (c: TrailCredit, stillOpen: StillOpen): Share[] => {
    const pieces = piecesOf(
      { id: c.id, amount: WHOLE.toString(), reservedForLane: c.reserved_for_lane, batchId: c.batch_id },
      { chain: c.chain, dust: false, transfer: trail.transfer, returned: (b) => trail.batch(b, c.asset), withdrawn: trail.withdrawn },
    );
    const open = c.batch_id === null;
    return merged(pieces.map((p) => (open && (p.status === "scheduled" || p.status === "held") ? { ...p, status: stillOpen } : p)));
  };
  /**
   * Reads again until every fate the reading needs is known, each found the same way, on a list instead of the call stack: money can
   * come back thousands of times in a row.
   */
  const settled = <T>(read: () => T): T => {
    for (;;) {
      missing = [];
      const out = read();
      if (missing.length === 0) return out;
      const todo = missing;
      while (todo.length > 0) {
        const [c, stillOpen] = todo[todo.length - 1]!;
        missing = [];
        solving.add(c.id);
        const fate = fates.get(c.id) ?? readFate(c, stillOpen);
        if (missing.length > 0) {
          todo.push(...missing);
          continue;
        }
        fates.set(c.id, fate);
        solving.delete(c.id);
        todo.pop();
      }
    }
  };
  /** One share per outcome: money that goes round many times would otherwise double its shares each time. */
  const merged = (shares: readonly Share[]): Share[] =>
    [...grouped(shares, (s) => `${s.status}:${s.chain ?? ""}:${s.asks ?? ""}:${s.reason ?? ""}`).values()].map((same) => ({
      ...same[0]!,
      amount: same.reduce((n, s) => n + s.amount, 0n),
    }));
  const times = (fate: Share[], amount: bigint): Share[] => fate.map((s) => ({ ...s, amount: s.amount * amount }));

  const uses = new Map<string, BatchUse>();
  const trail: MoneyTrail = {
    batch(batchId, asset) {
      const key = `${batchId}:${asset}`;
      const known = uses.get(key);
      if (known) return known;
      const asked = missing.length;
      const shares: Share[] = [];
      for (const c of keptBack.get(key) ?? []) shares.push(...times(fateOf(c, "returned"), BigInt(c.amount)));
      for (const e of buys.get(key) ?? []) shares.push(...buyShares(e));
      const kept = cash.get(batchId)?.get(asset);
      if (kept) shares.push({ status: "cash", amount: kept * WHOLE });
      const use = { spent: (spent.get(key) ?? 0n) * WHOLE, returned: 0n, shares: merged(shares) };
      if (missing.length === asked) uses.set(key, use);
      return use;
    },
    transfer(id) {
      const op = ops.get(id);
      if (!op) return null;
      const c = byTransfer.get(id);
      const landed = c ? (c.wallet_id === op.dest_wallet_id ? "dest" : "source") : null;
      if (landed) return { state: op.state, landed, shares: fateOf(c, landed === "dest" ? "arrived" : "refunded") };
      return { state: op.state, landed, ...(op.state === "SETTLED" || op.state === "DELIVERED" ? { shares: [lost(WHOLE)] } : {}) };
    },
    withdrawn(creditId) {
      const p = partials.get(creditId);
      const c = byId.get(creditId);
      const refund = c?.asset === NATIVE && c.batch_id ? refunds.get(c.batch_id.slice(c.batch_id.indexOf(":") + 1)) : undefined;
      if (!p?.change && !refund) return null;
      const used = p?.change ? p.used : BigInt(c!.amount);
      const { pool, back } = refund ?? { pool: 1n, back: undefined };
      // Every credit that paid shares in the refund, in proportion; all in units of the pool, so nothing is rounded.
      const over = BigInt(back?.amount ?? "0");
      return [
        ...(p?.back
          ? times(fateOf(p.back, "returned"), used * pool)
          : [{ status: "withdrawn" as const, amount: used * (pool - over) * WHOLE }, ...(back ? times(fateOf(back, "returned"), used * over) : [])]),
        ...(p?.change ? times(fateOf(p.change, "returned"), BigInt(p.change.amount) * pool) : []),
      ];
    },
  };

  /** What one buy did with its money, besides buying: nothing is listed for what a confirmed buy spent. */
  function buyShares(e: ExecutionRow): Share[] {
    const back = bySource.get(e.id);
    const returned = BigInt(back?.amount ?? "0");
    const unbacked = unbackedAmount(e);
    const held = potAmount(e) - unbacked - returned;
    const out: Share[] = back ? times(fateOf(back, "returned"), returned) : [];
    // The pot claimed money the wallet didn't have: nobody can say where that went.
    if (unbacked > 0n) out.push(lost(unbacked * WHOLE));
    if (held <= 0n) return out;
    const amount = held * WHOLE;
    if (ACTIVE.has(e.status) || (e.status === "confirmed" && spendState(e).kind === "uncertain")) return [...out, { status: "buying", amount }];
    // Ended, and its money is neither spent nor back: its swap can't be told, or a repair returns it. Either is the owner's to settle.
    if (e.status !== "confirmed") return [...out, { status: "unsettled", amount }];
    if (e.params.cash === true) return [...out, { status: "cash", amount }];
    // A conversion only changed the coin: bought is what the money it paid out buys.
    return conversionFor(e) ? [...out, ...times(fateOf(byConversion.get(e.id), "scheduled"), held)] : out;
  }
  return {
    batch: (id, asset) => settled(() => trail.batch(id, asset)),
    transfer: (id) => settled(() => trail.transfer(id)),
    withdrawn: (id) => settled(() => trail.withdrawn(id)),
  };
}
