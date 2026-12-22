import type { DepositSummary } from "@diversify/shared";
import type { DepositRow, Store } from "../db/store.ts";
import { piecesOf } from "./deposit-split.ts";
import { moneyTrail } from "./money-trail.ts";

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
  const ids = [...priced.keys()];
  const credits = store.db
    .prepare(
      `SELECT c.id, c.deposit_id, c.amount, c.reserved_for_lane, c.batch_id, json_extract(s.config, '$.minDepositUsd') min_deposit_usd
       FROM credits c JOIN strategies s ON s.id = c.strategy_id WHERE c.deposit_id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(ids)) as {
    id: string;
    deposit_id: string;
    amount: string;
    reserved_for_lane: string | null;
    batch_id: string | null;
    min_deposit_usd: number | null;
  }[];
  const trail = moneyTrail(store, ids);
  const sums = new Map<string, Record<keyof DepositSummary, bigint>>();
  for (const c of credits) {
    const d = priced.get(c.deposit_id)!;
    const sum = sums.get(d.id) ?? { takenUsd: 0n, boughtUsd: 0n, buyingUsd: 0n, waitingUsd: 0n, keptUsd: 0n, needsYouUsd: 0n, untracedUsd: 0n };
    sums.set(d.id, sum);
    sum.takenUsd += BigInt(c.amount);
    const pieces = piecesOf(
      { id: c.id, amount: c.amount, reservedForLane: c.reserved_for_lane, batchId: c.batch_id },
      {
        chain: d.chain,
        dust: c.min_deposit_usd !== null && d.usdValue! < c.min_deposit_usd,
        transfer: trail.transfer,
        returned: (batchId) => trail.batch(batchId, d.asset),
        withdrawn: trail.withdrawn,
      },
    );
    for (const p of pieces) {
      // A proposal waits for the owner's approval, though its money still counts as held where it is.
      if (p.asks || p.status === "stopped" || p.status === "unsettled") sum.needsYouUsd += p.amount;
      else if (p.status === "bought") sum.boughtUsd += p.amount;
      else if (p.status === "buying") sum.buyingUsd += p.amount;
      else if (p.status === "cash") sum.keptUsd += p.amount;
      else if (p.status === "untraced") sum.untracedUsd += p.amount;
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
      untracedUsd: usd(sum.untracedUsd),
    });
  }
  return out;
}
