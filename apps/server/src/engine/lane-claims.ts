import type { BridgeState } from "@diversify/shared";
import { listBridgeOps } from "../db/bridge-store.ts";
import type { Store } from "../db/store.ts";
import { HELD_NOTE } from "./lane-holds.ts";

/**
 * Money on a wallet that no pot claims and that is not free either, because a lane transfer (docs/CHAIN_LANES.md, phase 4) speaks for
 * it. The credits a transfer consumed no longer claim their money, so without this a withdrawal, a manual bridge or a funding would
 * see it as free. Per asset, in base units. Every place that works out what a wallet holds free of pots and trades reads this.
 *
 *  - the source wallet, from the moment the transfer is made (or proposed) until its deposit is mined, and while it waits for the owner (the
 *    deposit may or may not have gone);
 *  - the destination wallet, from the moment the fill may land until it is credited (at least what the order guarantees), and while
 *    the transfer waits for the owner;
 *  - deposits held while a transfer was under way (engine/lane-holds.ts): they are not planned yet, so no pot claims them, and they
 *    are either this transfer's payout or an ordinary deposit about to be planned. A fill that is both held and expected is counted
 *    twice for that short while: the books err on the side of not offering money that is not free.
 */
// PLANNED: a proposal waiting for the owner (ADR 0005); its credits are consumed, so its money is claimed here.
const SOURCE_STATES = new Set(["PLANNED", "APPROVED", "SOURCE_SUBMITTED", "RECOVERY_REQUIRED"]);
const DEST_STATES = new Set(["SOURCE_CONFIRMED", "BRIDGE_PENDING", "DESTINATION_RECEIVED", "RECOVERY_REQUIRED"]);

export function laneClaims(store: Store, walletId: string): Map<string, bigint> {
  const claims = new Map<string, bigint>();
  const add = (asset: string, amount: bigint) => claims.set(asset, (claims.get(asset) ?? 0n) + amount);
  const states = [...new Set([...SOURCE_STATES, ...DEST_STATES])] as BridgeState[];
  for (const op of listBridgeOps(store, { states, limit: 1_000 })) {
    if (op.kind !== "lane" || op.mode !== "live") continue;
    if (op.sourceWalletId === walletId && SOURCE_STATES.has(op.state)) add(op.sourceAsset, BigInt(op.amount));
    if (op.destWalletId === walletId && DEST_STATES.has(op.state)) add(op.destAsset, BigInt(op.receivedAmount ?? op.plan.lane?.quote.minOut ?? "0"));
  }
  const held = store.db
    .prepare("SELECT asset, amount FROM deposits WHERE wallet_id = ? AND status = 'pending' AND note = ? AND simulated = 0")
    .all(walletId, HELD_NOTE) as { asset: string; amount: string }[];
  for (const d of held) add(d.asset, BigInt(d.amount));
  return claims;
}
