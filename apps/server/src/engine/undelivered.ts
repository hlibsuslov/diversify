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

/**
 * Confirmed transfers of a strategy's bought coin that sent less than the buy received, from versions that kept the rest as the gas
 * reserve and recorded nothing (one on production, 2026-12-22). Left out: any whose coin may be gone (a withdrawal or a move between
 * chains took coin from the wallet since), and any whose strategy closed or delivers elsewhere now.
 */
export function unrecordedRests(store: Store): { forward: ExecutionRow; bought: string }[] {
  const ids = store.db
    .prepare(
      `SELECT f.id, f.parent_id AS buy FROM executions f JOIN executions b ON b.id = f.parent_id
       WHERE f.kind = 'forward' AND f.status = 'confirmed' AND f.asset_in = ? AND json_extract(f.params, '$.forwardAsked') IS NULL
         AND b.kind = 'auto_buy' AND b.status = 'confirmed' AND (f.mode = 'live' OR f.chain = 'mock')
         AND NOT EXISTS (SELECT 1 FROM executions r WHERE r.parent_id = f.id AND r.kind = 'forward')
         AND NOT EXISTS (SELECT 1 FROM executions w WHERE w.wallet_id = f.wallet_id AND w.kind = 'withdraw' AND w.asset_in = f.asset_in
           AND w.status NOT IN ('failed', 'skipped', 'cancelled') AND w.updated_at >= f.updated_at)
         AND NOT EXISTS (SELECT 1 FROM bridge_ops o WHERE o.source_wallet_id = f.wallet_id AND o.source_asset = f.asset_in AND o.updated_at >= f.updated_at)`,
    )
    .all(NATIVE) as { id: string; buy: string }[];
  return ids.flatMap(({ id, buy: buyId }) => {
    const [forward, buy] = [store.getExecution(id)!, store.getExecution(buyId)!];
    const less = buy.actualOut !== null && receivedAsset(buy.assetOut ?? "") === NATIVE && BigInt(forward.amountIn) < BigInt(buy.actualOut);
    return less && recipientStands(store, buy) ? [{ forward, bought: buy.actualOut! }] : [];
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
