import { NATIVE } from "@diversify/shared";
import type { Store } from "../db/store.ts";
import { laneClaims } from "./lane-claims.ts";
import { potAmount, unbackedAmount, unsettledBuys } from "./settlement.ts";
import { unresolvedWithdrawals } from "./withdrawals.ts";

/** Per asset, what open trades and withdrawals of the wallet carry (the coin kept for their network fees included), and what lane transfers speak for (real money only). */
export function flyingOn(store: Store, walletId: string): Map<string, bigint> {
  const flying = new Map<string, bigint>();
  for (const e of store.executionsByStatus(["pending", "quoted", "simulated", "signed", "submitted", "held"])) {
    if (e.walletId !== walletId || e.params.simulated === true) continue;
    // Planned on paper, it is only ever made on paper (Executor.modeFor): it takes nothing. On the simulator it does.
    if (e.kind === "withdraw" && e.chain !== "mock" && e.params.runMode === "paper") continue;
    flying.set(e.assetIn, (flying.get(e.assetIn) ?? 0n) + (e.kind === "withdraw" || e.kind === "forward" ? BigInt(e.amountIn) : potAmount(e)));
    // And the coin it was let in on for its network fee, or two queued sends would both count on the same coin (ADR 0006). The transfer
    // after a conversion's buy has none of its own: the buy's covers both.
    const kept = e.params.feeReserve ?? (e.kind === "forward" && e.parentId ? store.getExecution(e.parentId)?.params.feeReserve : undefined);
    if (typeof kept === "string") flying.set(NATIVE, (flying.get(NATIVE) ?? 0n) + BigInt(kept));
  }
  // A withdrawal of strategies' money whose transfer may or may not have gone: reserved until the owner resolves it (ADR 0006).
  for (const u of unresolvedWithdrawals(store, walletId)) flying.set(u.asset, (flying.get(u.asset) ?? 0n) + u.amount);
  // The same for a buy given up on as expired: its swap may have spent the money, or left it on the wallet.
  for (const e of unsettledBuys(store, walletId)) flying.set(e.assetIn, (flying.get(e.assetIn) ?? 0n) + potAmount(e) - unbackedAmount(e));
  // A lane transfer's money, and deposits held for one: not a pot's, not free (engine/lane-claims.ts).
  for (const [asset, amount] of laneClaims(store, walletId)) flying.set(asset, (flying.get(asset) ?? 0n) + amount);
  return flying;
}

/** Per asset, all the books know to be on the wallet: the open credits of its pots and what is in flight (real money only). */
export function walletClaims(store: Store, walletId: string): Map<string, bigint> {
  const claims = flyingOn(store, walletId);
  const credits = store.db.prepare("SELECT asset, amount FROM credits WHERE wallet_id = ? AND batch_id IS NULL AND simulated = 0").all(walletId) as {
    asset: string;
    amount: string;
  }[];
  for (const c of credits) claims.set(c.asset, (claims.get(c.asset) ?? 0n) + BigInt(c.amount));
  return claims;
}
