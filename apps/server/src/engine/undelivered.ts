import { destinationOn, NATIVE } from "@diversify/shared";
import { receivedAsset } from "../chains/solana/balances.ts";
import type { ExecutionRow, Store } from "../db/store.ts";
import { sameAddress } from "./delivery.ts";
import { isClosed } from "./lifecycle.ts";

/**
 * Confirmed buys for another address that no transfer followed: versions before the transfer was written with its buy's confirmation could
 * stop between the two. `certain`: nothing of that token left the wallet or was claimed there since the buy, by the engine's records, and
 * its strategy still delivers to that address. Only those may be sent without asking: the owner may have moved the others by hand, and a
 * transfer would then take somebody else's tokens.
 */
export function undeliveredBuys(store: Store): { buy: ExecutionRow; certain: boolean }[] {
  const ids = store.db
    .prepare(
      `SELECT e.id FROM executions e WHERE e.status = 'confirmed' AND e.kind IN ('auto_buy', 'manual_buy') AND e.to_address IS NOT NULL
         AND e.asset_out IS NOT NULL AND CAST(e.actual_out AS REAL) > 0 AND COALESCE(e.delivery, 'forward') NOT IN ('direct', 'none')
         AND NOT EXISTS (SELECT 1 FROM executions f WHERE f.parent_id = e.id AND f.kind = 'forward')
         AND json_extract(e.params, '$.undeliveredSeen') IS NULL`,
    )
    .all() as { id: string }[];
  return ids.map(({ id }) => {
    const buy = store.getExecution(id)!;
    return { buy, certain: untouched(store, buy) && recipientStands(store, buy) };
  });
}

function untouched(store: Store, buy: ExecutionRow): boolean {
  // The coin pays network fees, so some of it always leaves.
  if (receivedAsset(buy.assetOut!) === NATIVE) return false;
  const at = { wallet: buy.walletId, asset: buy.assetOut!, since: buy.createdAt };
  const any = (sql: string, more = {}) => store.db.prepare(sql).get({ ...at, ...more }) !== undefined;
  return !(
    any("SELECT 1 FROM executions WHERE wallet_id = :wallet AND asset_in = :asset AND updated_at >= :since AND id <> :id", { id: buy.id }) ||
    any("SELECT 1 FROM bridge_ops WHERE source_wallet_id = :wallet AND source_asset = :asset AND updated_at >= :since") ||
    any("SELECT 1 FROM credits WHERE wallet_id = :wallet AND asset = :asset AND created_at >= :since")
  );
}

function recipientStands(store: Store, buy: ExecutionRow): boolean {
  const s = buy.strategyId ? store.getStrategy(buy.strategyId) : null;
  if (!s || isClosed(s)) return false;
  const to = destinationOn(s.destination, s.chain, buy.chain);
  return to !== null && sameAddress(buy.chain, to, buy.toAddress!);
}

/** The owner looked at one that is listed and it needs nothing more: not listed again, and never sent. False when it isn't listed. */
export function dismissUndelivered(store: Store, id: string): boolean {
  if (!undeliveredBuys(store).some((u) => u.buy.id === id && !u.certain)) return false;
  store.db.prepare("UPDATE executions SET params = json_set(params, '$.undeliveredSeen', json('true')) WHERE id = ?").run(id);
  return true;
}
