import { NATIVE, type WalletResiduals } from "@diversify/shared";
import type { App } from "../app.ts";
import type { ChainDriver } from "../chains/types.ts";
import type { WalletRow } from "../db/store.ts";
import { DEFAULT_FEE_LEVEL, nativeFeeReserve } from "../engine/executor.ts";
import { laneClaims } from "../engine/lane-claims.ts";
import { lifecycleOf } from "../engine/lifecycle.ts";
import { potAmount, unbackedAmount, unsettledBuys } from "../engine/settlement.ts";
import { unresolvedWithdrawals } from "../engine/withdrawals.ts";
import { HttpError } from "./http.ts";
import { walletBalances } from "./routes-trading.ts";

/**
 * What a wallet holds that no strategy's pot and no open trade claims, per asset: the only money that can be sent, bridged, funded
 * into a pot or run without touching another strategy's. Real money only (paper credits and trades are test money). Every place
 * that spends a wallet's free money reads it here (withdrawals, convert, bridges, transfer requests, fundings and one-time runs), so
 * what counts as claimed can't differ between them.
 */
export async function walletResiduals(app: App, w: WalletRow, extra: readonly string[] = []): Promise<WalletResiduals> {
  // What is in flight is read before the balances and again after: an operation that settles in between (its money leaves the wallet
  // and its claim ends) is counted at the larger of the two, so the free amount is never overstated by it.
  const before = flyingOn(app, w);
  const balances = await walletBalances(app, w, extra);
  // A strategy with lanes has a wallet on each chain: only the credits on this wallet claim its balance, those owed to another lane
  // included (they are money of the strategy on this wallet, never a residual). Every open real credit on the wallet counts, whatever
  // its strategy's state.
  const claims = new Map<string, Map<string, bigint>>(); // asset -> strategy -> amount
  const credits = app.store.db
    .prepare("SELECT strategy_id, asset, amount FROM credits WHERE wallet_id = ? AND batch_id IS NULL AND simulated = 0")
    .all(w.id) as { strategy_id: string; asset: string; amount: string }[];
  for (const c of credits) {
    const m = claims.get(c.asset) ?? new Map<string, bigint>();
    m.set(c.strategy_id, (m.get(c.strategy_id) ?? 0n) + BigInt(c.amount));
    claims.set(c.asset, m);
  }
  const flying = flyingOn(app, w);
  for (const [asset, amount] of before) if (amount > (flying.get(asset) ?? 0n)) flying.set(asset, amount);
  return {
    walletId: w.id,
    checkedAt: new Date().toISOString(),
    assets: balances.map((b) => {
      const m = claims.get(b.asset) ?? new Map<string, bigint>();
      const claimed = [...m.values()].reduce((a, v) => a + v, 0n);
      const inFlight = flying.get(b.asset) ?? 0n;
      return {
        asset: b.asset,
        symbol: b.symbol,
        decimals: b.decimals,
        balance: b.amount,
        claimedByPots: claimed.toString(),
        inFlight: inFlight.toString(),
        free: (BigInt(b.amount) - claimed - inFlight).toString(),
        usdValue: b.usdValue,
        strategies: [...m].flatMap(([id, amount]) => {
          const s = app.store.getStrategy(id);
          return s ? [{ strategyId: id, name: s.name, lifecycle: lifecycleOf(app.store, s), amount: amount.toString() }] : [];
        }),
      };
    }),
  };
}

/** Per asset, what open trades and withdrawals of the wallet carry (the coin kept for their network fees included), and what lane transfers speak for (real money only). */
function flyingOn(app: App, w: WalletRow): Map<string, bigint> {
  const flying = new Map<string, bigint>();
  for (const e of app.store.executionsByStatus(["pending", "quoted", "simulated", "signed", "submitted", "held"])) {
    if (e.walletId !== w.id || e.params.simulated === true) continue;
    flying.set(e.assetIn, (flying.get(e.assetIn) ?? 0n) + (e.kind === "withdraw" || e.kind === "forward" ? BigInt(e.amountIn) : potAmount(e)));
    // And the coin it was let in on for its network fee, or two queued sends would both count on the same coin (ADR 0006). The transfer
    // after a conversion's buy has none of its own: the buy's covers both.
    const kept = e.params.feeReserve ?? (e.kind === "forward" && e.parentId ? app.store.getExecution(e.parentId)?.params.feeReserve : undefined);
    if (typeof kept === "string") flying.set(NATIVE, (flying.get(NATIVE) ?? 0n) + BigInt(kept));
  }
  // A withdrawal of strategies' money whose transfer may or may not have gone: reserved until the owner resolves it (ADR 0006).
  for (const u of unresolvedWithdrawals(app.store, w.id)) flying.set(u.asset, (flying.get(u.asset) ?? 0n) + u.amount);
  // The same for a buy given up on as expired: its swap may have spent the money, or left it on the wallet.
  for (const e of unsettledBuys(app.store, w.id)) flying.set(e.assetIn, (flying.get(e.assetIn) ?? 0n) + potAmount(e) - unbackedAmount(e));
  // A lane transfer's money, and deposits held for one: not a pot's, not free (engine/lane-claims.ts).
  for (const [asset, amount] of laneClaims(app.store, w.id)) flying.set(asset, (flying.get(asset) ?? 0n) + amount);
  return flying;
}

/** The free amount of one asset (base units), below zero when the claims on it are more than the wallet holds. */
export async function signedFreeOf(app: App, w: WalletRow, asset: string): Promise<bigint> {
  const row = (await walletResiduals(app, w, [asset])).assets.find((a) => a.asset === asset);
  return row ? BigInt(row.free) : 0n;
}

/** The free amount of one asset (base units), never below zero. */
export async function freeOf(app: App, w: WalletRow, asset: string): Promise<bigint> {
  const free = await signedFreeOf(app, w, asset);
  return free > 0n ? free : 0n;
}

/** What is kept for a transfer estimated at `maxFee`: EVM gas prices move before it is signed, so 30% more there. */
export const feeReserveOf = (driver: Pick<ChainDriver, "kind">, { maxFee }: { maxFee: bigint }): bigint =>
  driver.kind === "evm" ? (maxFee * 13n) / 10n : maxFee;

/**
 * The chain's coin a transfer of `asset` to `to` needs kept for its network fee: for the coin, what the executor keeps when it sends it
 * (nativeFeeReserve); for a token, its transfer's fee with the same margin. A contract wallet's operator pays its fees: nothing.
 */
export async function transferFeeReserve(app: App, w: WalletRow, asset: string, to: string): Promise<bigint> {
  if (w.keySource === "contract") return 0n;
  const driver = app.chains.get(w.chain);
  try {
    if (asset === NATIVE) return (await nativeFeeReserve(driver, w.address, to, DEFAULT_FEE_LEVEL)).reserve;
    return feeReserveOf(driver, await driver.estimateTransferFee(w.address, asset, to, DEFAULT_FEE_LEVEL));
  } catch (err) {
    throw new HttpError(502, "no_estimate", `Can't estimate the network fee: ${(err as Error).message}`);
  }
}
