import type { BridgeState, DepositSummary } from "@diversify/shared";
import type { DepositRow, Store } from "../db/store.ts";
import { type BatchUse, piecesOf } from "./deposit-split.ts";
import { batchCashKept } from "./reconcile.ts";
import { isPotFunded, potAmount, spendState } from "./settlement.ts";

const marks = (ids: readonly unknown[]) => ids.map(() => "?").join(", ");

/**
 * What became of the money each batch took, per input asset, keyed `<batch>:<asset>`: given back, held by a buy nobody can call done
 * yet, or kept as the stablecoin share. The rest was bought. Three reads, however many batches.
 */
export function batchUses(store: Store, batchIds: readonly string[]): (batchId: string, asset: string) => BatchUse {
  const uses = new Map<string, Required<BatchUse>>();
  const use = (batchId: string, asset: string) => {
    const key = `${batchId}:${asset}`;
    const found = uses.get(key) ?? { spent: 0n, returned: 0n, buying: 0n, kept: 0n };
    uses.set(key, found);
    return found;
  };
  if (batchIds.length) {
    const credits = store.db.prepare(`SELECT batch_id, asset, amount FROM credits WHERE batch_id IN (${marks(batchIds)})`).all(...batchIds) as {
      batch_id: string;
      asset: string;
      amount: string;
    }[];
    for (const c of credits) use(c.batch_id, c.asset).spent += BigInt(c.amount);
    // What a batch kept back for a token it couldn't buy is in the pot again too; a conversion's output is not: that money was spent.
    const kept = store.db
      .prepare(
        `SELECT source_batch_id, asset, amount FROM credits WHERE source_batch_id IN (${marks(batchIds)}) AND source_execution_id IS NULL AND converted_from IS NULL`,
      )
      .all(...batchIds) as { source_batch_id: string; asset: string; amount: string }[];
    for (const c of kept) use(c.source_batch_id, c.asset).returned += BigInt(c.amount);
    for (const { execution: e, returned } of store.executionsOfBatches(batchIds)) {
      if (!e.batchId || !isPotFunded(e)) continue;
      const u = use(e.batchId, e.assetIn);
      const back = BigInt(returned ?? "0");
      const held = potAmount(e) - back;
      u.returned += back;
      if (held > 0n && (e.status !== "confirmed" || spendState(e).kind === "uncertain")) u.buying += held;
    }
    for (const b of store.batchPlans(batchIds)) for (const [asset, amount] of batchCashKept(b.plan, b.chain)) use(b.id, asset).kept += amount;
  }
  return (batchId, asset) => uses.get(`${batchId}:${asset}`) ?? { spent: 0n, returned: 0n };
}

/**
 * Deposits summed over the strategies that took them, for a page of the feed: a fixed number of reads, whatever the page holds. The same
 * reading of each credit as the deposit's own split (piecesOf). A deposit no strategy took, or without a price, has none.
 */
export function depositSummaries(
  store: Store,
  deposits: readonly Pick<DepositRow, "id" | "chain" | "asset" | "amount" | "usdValue">[],
): Map<string, DepositSummary> {
  const out = new Map<string, DepositSummary>();
  const priced = new Map(deposits.filter((d) => d.usdValue !== null && BigInt(d.amount) > 0n).map((d) => [d.id, d]));
  if (priced.size === 0) return out;
  const credits = store.db
    .prepare(
      `SELECT c.deposit_id, c.amount, c.reserved_for_lane, c.batch_id, json_extract(s.config, '$.minDepositUsd') min_deposit_usd, b.state, b.source_wallet_id, b.dest_wallet_id,
         (SELECT t.wallet_id FROM credits t WHERE t.transferred_from = b.id) landed
       FROM credits c JOIN strategies s ON s.id = c.strategy_id LEFT JOIN bridge_ops b ON c.batch_id = 'lane:' || b.id
       WHERE c.deposit_id IN (${marks([...priced.keys()])})`,
    )
    .all(...priced.keys()) as {
    deposit_id: string;
    amount: string;
    reserved_for_lane: string | null;
    batch_id: string | null;
    min_deposit_usd: number | null;
    state: BridgeState | null;
    source_wallet_id: string | null;
    dest_wallet_id: string | null;
    landed: string | null;
  }[];
  const used = batchUses(store, [...new Set(credits.flatMap((c) => (c.batch_id && !c.batch_id.includes(":") ? [c.batch_id] : [])))]);
  const sums = new Map<string, Record<keyof DepositSummary, bigint>>();
  for (const c of credits) {
    const d = priced.get(c.deposit_id)!;
    const sum = sums.get(d.id) ?? { takenUsd: 0n, boughtUsd: 0n, buyingUsd: 0n, waitingUsd: 0n, keptUsd: 0n, needsYouUsd: 0n };
    sums.set(d.id, sum);
    sum.takenUsd += BigInt(c.amount);
    const pieces = piecesOf(
      { amount: c.amount, reservedForLane: c.reserved_for_lane, batchId: c.batch_id },
      {
        chain: d.chain,
        dust: c.min_deposit_usd !== null && d.usdValue! < c.min_deposit_usd,
        transfer: () => (c.state ? { state: c.state, landed: c.landed === null ? null : c.landed === c.dest_wallet_id ? "dest" : "source" } : null),
        returned: (batchId) => used(batchId, d.asset),
      },
    );
    for (const p of pieces) {
      // A proposal waits for the owner's approval, though its money still counts as held where it is.
      const asks = p.status === "stopped" || (p.status === "held" && c.state === "PLANNED");
      if (asks) sum.needsYouUsd += p.amount;
      else if (p.status === "bought") sum.boughtUsd += p.amount;
      else if (p.status === "buying") sum.buyingUsd += p.amount;
      else if (p.status === "cash") sum.keptUsd += p.amount;
      else if (!["ignored", "closed", "withdrawn"].includes(p.status)) sum.waitingUsd += p.amount;
    }
  }
  for (const [id, sum] of sums) {
    const d = priced.get(id)!;
    const usd = (part: bigint) => Math.round(((d.usdValue! * Number(part)) / Number(d.amount)) * 100) / 100;
    out.set(id, {
      takenUsd: usd(sum.takenUsd),
      boughtUsd: usd(sum.boughtUsd),
      buyingUsd: usd(sum.buyingUsd),
      waitingUsd: usd(sum.waitingUsd),
      keptUsd: usd(sum.keptUsd),
      needsYouUsd: usd(sum.needsYouUsd),
    });
  }
  return out;
}
