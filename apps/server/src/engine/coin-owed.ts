import { NATIVE } from "@diversify/shared";
import { WSOL_MINT } from "../chains/solana/balances.ts";
import { NOT_CONVERSION, type ExecutionRow, type Store } from "../db/store.ts";

/** Waits until the wallet holds more than its fee reserve: a bought coin's transfer, or the part of one that the reserve kept. Not in motion. */
export const waitsForReserve = (e: Pick<ExecutionRow, "status" | "params">): boolean => e.status === "pending" && e.params.waitingFor === "reserve";

/** What a transfer of a bought coin has to deliver: more than its `amountIn` when the fee reserve kept a part of it. */
export const owedBy = (e: Pick<ExecutionRow, "amountIn" | "params">): bigint =>
  BigInt(typeof e.params.forwardAsked === "string" ? e.params.forwardAsked : e.amountIn);

/**
 * The chain's coin on the wallet that strategies bought and that no open transfer speaks for: it looks like coin for fees, and is not.
 * Coin the owner withdraws is taken off it first: what they took out covers what was bought. Coin they moved without the engine is not
 * known here, so this can then be more than is left.
 */
export function boughtCoinHeld(store: Store, walletId: string): bigint {
  const ids = store.db
    .prepare(
      `SELECT id FROM executions
       WHERE wallet_id = ? AND (mode = 'live' OR chain = 'mock') AND COALESCE(json_extract(params, '$.simulated'), 0) = 0
         AND ((kind = 'auto_buy' OR (kind = 'manual_buy' AND to_address IS NOT NULL)) AND status = 'confirmed' AND asset_out IN (?, ?) AND ${NOT_CONVERSION}
                AND COALESCE(delivery, 'forward') <> 'direct'
           OR kind = 'forward' AND asset_in = ? AND status NOT IN ('failed', 'skipped', 'cancelled')
           OR kind = 'withdraw' AND asset_in = ? AND status = 'confirmed')
       ORDER BY rowid`,
    )
    .all(walletId, NATIVE, WSOL_MINT, NATIVE, NATIVE) as { id: string }[];
  const moves = ids.map(({ id }) => {
    const e = store.getExecution(id)!;
    if (e.kind === "withdraw") return { at: e.updatedAt, order: 2, amount: -BigInt(e.amountIn) };
    // A transfer counts from its buy on: its coin was never held, whatever was withdrawn before it went.
    if (e.kind === "forward")
      return { at: store.buyBehind(e)?.updatedAt ?? e.createdAt, order: 1, amount: -(e.status === "confirmed" ? BigInt(e.amountIn) : owedBy(e)) };
    return { at: e.updatedAt, order: 0, amount: BigInt(e.actualOut ?? "0") };
  });
  moves.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.order - b.order));
  return moves.reduce((held, m) => (held + m.amount > 0n ? held + m.amount : 0n), 0n);
}

/** What open transfers of bought coin still have to deliver from this wallet. */
export function coinOwed(store: Store, walletId: string): bigint {
  return store
    .executionsByStatus(["pending", "quoted", "simulated", "signed", "submitted"])
    .filter((e) => e.walletId === walletId && e.kind === "forward" && e.assetIn === NATIVE && e.params.simulated !== true)
    .reduce((sum, e) => sum + owedBy(e), 0n);
}
