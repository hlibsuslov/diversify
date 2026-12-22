import type { ExecutionRow, Store } from "../db/store.ts";

/**
 * Confirmed buys for another address that no transfer followed: versions before the transfer was written with its buy's confirmation could
 * stop between the two. Never sent by the engine: the tokens may have left the wallet outside it, which no record says, and a transfer
 * would then take another buy's. The owner looks at each and dismisses it (stuck.ts).
 */
export function undeliveredBuys(store: Store): ExecutionRow[] {
  const ids = store.db
    .prepare(
      `SELECT e.id FROM executions e WHERE e.status = 'confirmed' AND e.kind IN ('auto_buy', 'manual_buy') AND e.to_address IS NOT NULL
         AND e.asset_out IS NOT NULL AND CAST(e.actual_out AS REAL) > 0 AND COALESCE(e.delivery, 'forward') NOT IN ('direct', 'none')
         AND NOT EXISTS (SELECT 1 FROM executions f WHERE f.parent_id = e.id AND f.kind = 'forward')
         AND json_extract(e.params, '$.undeliveredSeen') IS NULL`,
    )
    .all() as { id: string }[];
  return ids.map(({ id }) => store.getExecution(id)!);
}

/** The owner looked at one that is listed and it needs nothing more: not listed again. False when it isn't listed. */
export function dismissUndelivered(store: Store, id: string): boolean {
  if (!undeliveredBuys(store).some((buy) => buy.id === id)) return false;
  store.db.prepare("UPDATE executions SET params = json_set(params, '$.undeliveredSeen', json('true')) WHERE id = ?").run(id);
  return true;
}
