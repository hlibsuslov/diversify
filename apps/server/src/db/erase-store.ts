import type { Store } from "./store.ts";

/**
 * Erasing the history of what is removed (ADR 0029), for an owner who chose it. The row itself stays without its name: a wallet's says that
 * the address was here and which strategies had it (what bounds an API key, ADR 0020), so neither can be forgotten by erasing. So does a line per
 * erased deposit, or one read again would be credited again. Whoever calls this has checked that nothing of it is still open and that
 * the daily limits no longer count it (engine/removal.ts).
 */

/** The batches made on a wallet: those of its lane, or of the strategy whose own wallet it is. */
const BATCHES_ON = `SELECT b.id FROM batches b JOIN strategies s ON s.id = b.strategy_id
  LEFT JOIN strategy_lanes l ON l.strategy_id = s.id AND l.chain = json_extract(b.plan, '$.lane') WHERE COALESCE(l.wallet_id, s.wallet_id) = :id`;

/** The kinds the monitor calls our own (Monitor.ownDelivery): a withdrawal to another wallet of ours is a deposit there. */
const DELIVERS = "kind IN ('auto_buy', 'manual_buy', 'forward')";
/**
 * What our own buys and lane transfers paid out was never a deposit, which the monitor knows by the record that is erased here. A scan
 * that has not got that far yet (its chain was unreadable for days) must not take it for one.
 */
const forgetDeliveries = (executions: string, moves: string): string[] => [
  `INSERT OR IGNORE INTO erased_deposits (wallet_id, tx_hash)
     SELECT w.id, t.hash FROM (SELECT chain, wallet_id, to_address, tx_hash AS hash FROM executions WHERE ${DELIVERS} AND (${executions})
         UNION SELECT chain, wallet_id, to_address, json_extract(x.value, '$.signed.hash') FROM executions, json_each(txs) x WHERE ${DELIVERS} AND (${executions})) t
       JOIN wallets w ON w.chain = t.chain AND (w.id = t.wallet_id OR LOWER(w.address) = LOWER(t.to_address)) WHERE t.hash IS NOT NULL`,
  // As scans write it: an EVM hash in lower case, a Solana signature as it is.
  `INSERT OR IGNORE INTO erased_deposits (wallet_id, tx_hash)
     SELECT w.id, CASE WHEN dest_tx_hash LIKE '0x%' THEN LOWER(dest_tx_hash) ELSE dest_tx_hash END
       FROM bridge_ops JOIN wallets w ON w.id IN (source_wallet_id, dest_wallet_id) WHERE kind = 'lane' AND dest_tx_hash IS NOT NULL AND (${moves})`,
];

/** The moves between chains that go with a wallet: one is also the history of the wallet at its other end, and goes with the last of the two. */
const MOVES_OF = `:id IN (source_wallet_id, dest_wallet_id)
  AND NOT EXISTS (SELECT 1 FROM wallets o WHERE o.id IN (source_wallet_id, dest_wallet_id) AND o.id != :id AND o.label != '')`;
const TRADES_OF = "strategy_id = :id OR parent_id IN (SELECT id FROM executions WHERE strategy_id = :id)";

const run = (store: Store, id: string, statements: readonly string[]): void =>
  store.transaction(() => {
    for (const sql of statements) store.db.prepare(sql).run({ id });
  });

export const eraseWallet = (store: Store, walletId: string): void =>
  run(store, walletId, [
    "INSERT OR IGNORE INTO erased_deposits (wallet_id, tx_hash) SELECT wallet_id, tx_hash FROM deposits WHERE wallet_id = :id",
    ...forgetDeliveries("wallet_id = :id", MOVES_OF),
    `DELETE FROM runs WHERE batch_id IN (${BATCHES_ON})`,
    `DELETE FROM batches WHERE id IN (${BATCHES_ON})`,
    "DELETE FROM executions WHERE wallet_id = :id",
    "DELETE FROM key_funding WHERE credit_id IN (SELECT id FROM credits WHERE wallet_id = :id)",
    // The wallet a transfer came from still counts what it took, and only as long as its arrival was credited (engine/reconcile.ts).
    "UPDATE bridge_ops SET arrival_erased = 1 WHERE id IN (SELECT transferred_from FROM credits WHERE wallet_id = :id)",
    "DELETE FROM credits WHERE wallet_id = :id",
    "DELETE FROM deposits WHERE wallet_id = :id",
    `DELETE FROM bridge_ops WHERE ${MOVES_OF}`,
    "UPDATE wallets SET label = '' WHERE id = :id",
  ]);

export const eraseStrategy = (store: Store, strategyId: string): void =>
  run(store, strategyId, [
    // Every deposit it took from, also one it shared: with its part gone, nothing may be credited from it later (missedDeposits).
    `INSERT OR IGNORE INTO erased_deposits (wallet_id, tx_hash) SELECT wallet_id, tx_hash FROM deposits
       WHERE id IN (SELECT deposit_id FROM credits WHERE strategy_id = :id)`,
    ...forgetDeliveries(TRADES_OF, "strategy_id = :id"),
    `DELETE FROM deposits WHERE id IN (SELECT deposit_id FROM credits WHERE strategy_id = :id)
       AND NOT EXISTS (SELECT 1 FROM credits o WHERE o.deposit_id = deposits.id AND o.strategy_id != :id)`,
    `DELETE FROM executions WHERE ${TRADES_OF}`,
    "DELETE FROM key_funding WHERE credit_id IN (SELECT id FROM credits WHERE strategy_id = :id)",
    "DELETE FROM credits WHERE strategy_id = :id",
    "DELETE FROM batches WHERE strategy_id = :id",
    "DELETE FROM runs WHERE strategy_id = :id",
    "DELETE FROM lane_approvals WHERE strategy_id = :id",
    "DELETE FROM bridge_ops WHERE kind = 'lane' AND strategy_id = :id",
    "DELETE FROM settings WHERE key LIKE 'replan:' || :id || ':%'",
    "UPDATE strategies SET name = '', close_plan = NULL WHERE id = :id",
  ]);

/** Whether anything of a wallet or strategy that a daily limit may count was made or changed since (ISO). */
export function changedSince(store: Store, what: { walletId: string } | { strategyId: string }, since: string): boolean {
  const [column, id, moves] =
    "walletId" in what
      ? (["wallet_id", what.walletId, ":id IN (source_wallet_id, dest_wallet_id)"] as const)
      : (["strategy_id", what.strategyId, "strategy_id = :id"] as const);
  return (
    store.db
      .prepare(
        `SELECT 1 WHERE EXISTS (SELECT 1 FROM executions e WHERE e.updated_at >= :since AND (e.${column} = :id
             OR e.parent_id IN (SELECT p.id FROM executions p WHERE p.${column} = :id)))
           OR EXISTS (SELECT 1 FROM key_funding k JOIN credits c ON c.id = k.credit_id WHERE k.created_at >= :since AND c.${column} = :id)
           OR EXISTS (SELECT 1 FROM bridge_ops WHERE updated_at >= :since AND ${moves})`,
      )
      .get({ id, since }) !== undefined
  );
}
