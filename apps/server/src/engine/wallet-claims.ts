import { NATIVE } from "@diversify/shared";
import type { ExecutionRow, Store } from "../db/store.ts";
import { coinOwed, owedBy, waitsForReserve } from "./coin-owed.ts";
import { laneClaims } from "./lane-claims.ts";
import { potAmount, unbackedAmount, unsettledBuys } from "./settlement.ts";
import { unresolvedWithdrawals } from "./withdrawals.ts";

/** An open execution that takes no real money of its wallet. */
function takesNothing(e: ExecutionRow): boolean {
  if (e.params.simulated === true) return true;
  // Planned on paper, it is only ever made on paper (Executor.modeFor): it takes nothing. On the simulator it does.
  if (e.kind === "withdraw" && e.chain !== "mock" && e.params.runMode === "paper") return true;
  // Closing token accounts spends nothing but its fee and brings coin in: the rent it will return is not money of the wallet yet.
  return e.kind === "close_accounts";
}

/** The coin an open execution keeps for its network fee. The transfer after a buy has none of its own: what the buy didn't use covers it. */
function feeKept(store: Store, e: ExecutionRow): bigint {
  if (typeof e.params.feeReserve === "string") return BigInt(e.params.feeReserve);
  const buy = e.kind === "forward" && e.parentId ? store.getExecution(e.parentId) : null;
  if (typeof buy?.params.feeReserve !== "string") return 0n;
  const left = BigInt(buy.params.feeReserve) - BigInt(buy.feeNative ?? "0");
  return left > 0n ? left : 0n;
}

/** Per asset, what open trades and withdrawals of the wallet carry (the coin kept for their network fees included), and what lane transfers speak for (real money only). */
export function flyingOn(store: Store, walletId: string): Map<string, bigint> {
  const flying = new Map<string, bigint>();
  for (const e of store.executionsByStatus(["pending", "quoted", "simulated", "signed", "submitted", "held"])) {
    if (e.walletId !== walletId || takesNothing(e)) continue;
    flying.set(e.assetIn, (flying.get(e.assetIn) ?? 0n) + (e.kind === "withdraw" ? BigInt(e.amountIn) : e.kind === "forward" ? owedBy(e) : potAmount(e)));
    // And the coin it was let in on for its network fee, or two queued sends would both count on the same coin (ADR 0006).
    const kept = feeKept(store, e);
    if (kept > 0n) flying.set(NATIVE, (flying.get(NATIVE) ?? 0n) + kept);
  }
  // A withdrawal of strategies' money whose transfer may or may not have gone: reserved until the owner resolves it (ADR 0006).
  for (const u of unresolvedWithdrawals(store, walletId)) flying.set(u.asset, (flying.get(u.asset) ?? 0n) + u.amount);
  // The same for a buy given up on as expired: its swap may have spent the money, or left it on the wallet.
  for (const e of unsettledBuys(store, walletId)) flying.set(e.assetIn, (flying.get(e.assetIn) ?? 0n) + potAmount(e) - unbackedAmount(e));
  // A lane transfer's money, and deposits held for one: not a pot's, not free (engine/lane-claims.ts).
  for (const [asset, amount] of laneClaims(store, walletId)) flying.set(asset, (flying.get(asset) ?? 0n) + amount);
  return flying;
}

/**
 * The chain's coin on the wallet of `transfer` that is spoken for by anything but transfers of bought coin: its pots, open buys and
 * withdrawals. What `transfer` keeps for its own fee is not another's, or it would wait for itself.
 */
export function coinClaimedByOthers(store: Store, transfer: ExecutionRow): bigint {
  return (walletClaims(store, transfer.walletId).get(NATIVE) ?? 0n) - coinOwed(store, transfer.walletId) - feeKept(store, transfer);
}

/** Whether anything of the wallet is moving or about to: a transfer that waits for coin above the gas reserve stands still. */
export function inMotion(store: Store, walletId: string): boolean {
  const flying = flyingOn(store, walletId);
  const still = store.executionsByStatus(["pending"]).filter((e) => e.walletId === walletId && waitsForReserve(e));
  flying.set(NATIVE, (flying.get(NATIVE) ?? 0n) - still.reduce((sum, e) => sum + owedBy(e), 0n));
  // A close of token accounts claims nothing, but once it is being made its rent is on the way: a balance read then is not one to compare.
  const closing = store.executionsByStatus(["quoted", "simulated", "signed", "submitted"]).some((e) => e.walletId === walletId && e.kind === "close_accounts");
  return closing || [...flying.values()].some((v) => v > 0n);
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
