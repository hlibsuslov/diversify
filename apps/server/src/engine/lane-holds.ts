import { normalizeAsset } from "@diversify/shared";
import type { ChainDriver } from "../chains/types.ts";
import { listBridgeOps } from "../db/bridge-store.ts";
import type { Store } from "../db/store.ts";
import { planDeposit } from "./planner.ts";

/**
 * Deposits that are held while a lane transfer is under way (docs/CHAIN_LANES.md, phase 4).
 *
 * A lane transfer puts money on a wallet of the strategy's own twice over: the solver's fill on the destination wallet, and, when
 * nobody fills, Relay's refund on the source wallet. To the monitor either is a transfer of USDT or USDC arriving at a deposit
 * address, and planning it as a deposit would credit money the strategy already owns (the biggest risk of this feature). So while
 * a live transfer may still pay into a wallet and coin, a new deposit there is stored as `pending`, noted HELD_NOTE, and planned
 * by nobody. When the transfer learns the transaction that paid it, that deposit is marked ignored (note `lane:<id>`) and the others
 * are released: they were real deposits after all. The lane funder's tick releases whatever is left with no transfer open.
 */

export const HELD_NOTE = "lane:held";

/**
 * Every state in which a live lane transfer may still pay into its wallets: from its money transaction being signed until it is
 * credited. A transfer waiting for the owner (RECOVERY_REQUIRED) holds too: its money is somewhere unknown, and a late fill must
 * never be mistaken for a deposit while the owner looks into it.
 */
const HOLDING = ["SOURCE_SUBMITTED", "SOURCE_CONFIRMED", "BRIDGE_PENDING", "DESTINATION_RECEIVED", "RECOVERY_REQUIRED"] as const;

export const holdKey = (walletId: string, asset: string): string => `${walletId}:${asset}`;

/** The wallet and coin pairs that new deposits must not be planned on right now. */
export function laneHolds(store: Store): Set<string> {
  const keys = new Set<string>();
  for (const op of listBridgeOps(store, { states: HOLDING, limit: 1_000 })) {
    if (op.kind !== "lane" || op.mode !== "live") continue;
    // Only an approval signed so far: nothing can arrive yet.
    if (!op.sourceTxs.some((t) => t.label !== "approve")) continue;
    keys.add(holdKey(op.destWalletId, op.destAsset));
    keys.add(holdKey(op.sourceWalletId, op.sourceAsset));
  }
  return keys;
}

/**
 * Stores what a transaction paid to the wallet of a transfer as the deposit the scan would have held for it, when the scan passed its
 * block without being able to read it (engine/scan-gaps.ts): a payout is only believed, and credited, from such a deposit. Named by
 * its transaction it can still be read. A block the scan has yet to come to is left to it.
 */
export async function holdPassedPayout(store: Store, driver: ChainDriver, walletId: string, asset: string, txHash: string): Promise<void> {
  const wallet = store.getWallet(walletId);
  const cursor = store.getCursor(walletId);
  if (!wallet || cursor === null || !driver.getTokenTransfersTo) return;
  const paid = await driver.getTokenTransfersTo(wallet.address, txHash, { cursor, probe: store.getKv<string>(`probe:${walletId}`) });
  store.transaction(() => {
    if (!laneHolds(store).has(holdKey(walletId, asset))) return;
    for (const d of paid) {
      if (normalizeAsset(wallet.chain, d.asset) !== asset) continue;
      store.insertDeposit({
        chain: wallet.chain,
        walletId,
        txHash: d.txHash,
        logIndex: d.logIndex,
        asset,
        amount: d.amount.toString(),
        fromAddress: d.from,
        blockNumber: d.height.toString(),
        blockTime: d.timestamp,
        status: "pending",
        note: HELD_NOTE,
        usdValue: null,
        simulated: false,
      });
    }
  });
}

/** The lane transfer that was paid out by this transaction (its fill or its refund), once the engine has learnt the hash. */
export function laneOpPaidBy(store: Store, txHash: string): string | null {
  const row = store.db.prepare("SELECT id FROM bridge_ops WHERE kind = 'lane' AND LOWER(dest_tx_hash) = LOWER(?) LIMIT 1").get(txHash) as
    | { id: string }
    | undefined;
  return row?.id ?? null;
}

/**
 * Plans the held deposits whose wallet and coin no live transfer holds any more. Call inside the transaction that ended or
 * credited a transfer, and from the funder's tick. Planning is the deposit's own (planDeposit): nothing here credits anything.
 */
export function releaseHeldDeposits(store: Store): number {
  const held = store.db.prepare("SELECT id FROM deposits WHERE status = 'pending' AND note = ? ORDER BY detected_at").all(HELD_NOTE) as { id: string }[];
  if (held.length === 0) return 0;
  const holds = laneHolds(store);
  return store.transaction(() => {
    let released = 0;
    for (const { id } of held) {
      const d = store.getDeposit(id);
      if (!d || holds.has(holdKey(d.walletId, d.asset))) continue;
      store.db.prepare("UPDATE deposits SET status = 'confirmed', note = NULL WHERE id = ? AND status = 'pending'").run(id);
      const wallet = store.getWallet(d.walletId);
      const row = store.getDeposit(id);
      if (wallet && row) planDeposit(store, wallet, row);
      released++;
    }
    return released;
  });
}

/** The payment that ended a lane transfer is not a deposit: it is marked ignored and names the transfer. Another in the same transaction is one. */
export function ignoreLanePayout(store: Store, walletId: string, asset: string, txHash: string, amount: bigint, opId: string): void {
  store.db
    .prepare(
      `UPDATE deposits SET status = 'ignored', note = ? WHERE id =
        (SELECT id FROM deposits WHERE wallet_id = ? AND asset = ? AND LOWER(tx_hash) = LOWER(?) AND amount = ? AND status = 'pending' ORDER BY log_index LIMIT 1)`,
    )
    .run(`lane:${opId}`, walletId, asset, txHash, amount.toString());
}
