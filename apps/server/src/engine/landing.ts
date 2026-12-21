import type { ChainDriver, SignedTx } from "../chains/types.ts";
import type { Store, WalletRow } from "../db/store.ts";

/**
 * Whether a transaction that looks expired is proven to have never landed. "Expired" alone is the answer of one node: the money of
 * such a transaction is given back only when this says true (or the owner checked it).
 *
 * Solana (and the simulator): the driver reads it from the wallet's own history. EVM: another transaction of ours, mined, sits on the
 * same nonce, and a nonce is used once. Everything else, a node that pruned or lags included, is not a proof.
 */
export async function neverLanded(store: Store, driver: ChainDriver, wallet: WalletRow, signed: SignedTx, sentAtMs: number): Promise<boolean> {
  if (driver.provesNeverLanded) return driver.provesNeverLanded(signed, { wallet: wallet.address, sentAtMs });
  const nonce = signed.validity.nonce;
  return driver.kind === "evm" && nonce !== undefined && minedOnNonce(store, wallet.id, nonce, signed.hash);
}

interface StoredTx {
  signed: { hash: string; validity: { nonce?: number } };
  state: string;
}

function minedOnNonce(store: Store, walletId: string, nonce: number, exceptHash: string): boolean {
  const like = `%"nonce":${nonce}%`;
  const rows = store.db
    .prepare(
      `SELECT txs FROM executions WHERE wallet_id = ? AND txs LIKE ?
       UNION ALL SELECT source_txs FROM bridge_ops WHERE source_wallet_id = ? AND source_txs LIKE ?
       UNION ALL SELECT dest_txs FROM bridge_ops WHERE dest_wallet_id = ? AND dest_txs LIKE ?`,
    )
    .all(walletId, like, walletId, like, walletId, like) as { txs: string }[];
  return rows
    .flatMap((r) => JSON.parse(r.txs) as StoredTx[])
    .some((t) => t.signed.validity.nonce === nonce && t.signed.hash !== exceptHash && (t.state === "confirmed" || t.state === "failed"));
}
