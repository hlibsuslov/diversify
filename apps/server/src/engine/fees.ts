import { NATIVE } from "@diversify/shared";
import type { ChainDriver, FeeLevel } from "../chains/types.ts";

/**
 * The network fee of one buy, as the scheduler plans it and the executor checks it: one rule for both, so a leg the planner
 * creates is a leg the executor lets through unless the fee rose since.
 */

/** A swap through a vault costs about 2.1 times the gas of a direct router swap (policy checks, TWAP reads). */
const VAULT_FEE_NUM = 21n;
const VAULT_FEE_DEN = 10n;

/**
 * Network fee of one send of `asset` (null: a token, not yet known) to a recipient, native base units: the chain's own figure for a
 * transfer where it has one, which is a fraction of a swap's (on Solana a third or less), else a swap's (never less than it may be).
 */
export async function deliveryFee(driver: ChainDriver, level: FeeLevel, asset: string | null): Promise<bigint> {
  return driver.estimateDeliveryFee ? driver.estimateDeliveryFee(asset, level) : driver.estimateSwapFee(level);
}

/**
 * Network fee of one buy paid with `assetIn`, native base units: the swap, plus the approval a token sends first on chains
 * that need one, plus `transfers` sends of the output (`assetOut`; each priced as a transfer, see deliveryFee), about 2.1 times
 * through a vault. Every token-paid buy is counted with its approval: the driver approves each swap's exact amount, so almost
 * every one needs it. The planner and the executor both use it, so a leg planned is a leg let through unless fees rose since.
 */
export async function buyFee(
  driver: ChainDriver,
  level: FeeLevel,
  assetIn: string,
  opts: {
    vault: boolean;
    transfers?: number;
    assetOut?: string | null /** Swaps the buy signs (a conversion and its buy: 2). */;
    swaps?: number /** Its approval already landed: not paid again. */;
    approved?: boolean;
  },
): Promise<bigint> {
  const swap = (await driver.estimateSwapFee(level)) * BigInt(opts.swaps ?? 1);
  const approval = assetIn !== NATIVE && !opts.approved && driver.estimateApprovalFee ? await driver.estimateApprovalFee(level) : 0n;
  const transfers = BigInt(opts.transfers ?? 0);
  const delivery = transfers > 0n ? transfers * (await deliveryFee(driver, level, opts.assetOut ?? null)) : 0n;
  const fee = swap + approval + delivery;
  return opts.vault ? (fee * VAULT_FEE_NUM) / VAULT_FEE_DEN : fee;
}

/** The smallest buy whose fee stays within `maxFeePct` of it, USD. */
export const minBuyUsd = (feeUsd: number, maxFeePct: number): number => feeUsd / (maxFeePct / 100);

/** A dollar amount for a message: cents from $0.10 up, two significant digits below (a fee of $0.024 is not "$0.02"). */
export const usdText = (usd: number): string => `$${usd >= 0.1 ? usd.toFixed(2) : usd.toPrecision(2)}`;

export interface AssetFee {
  asset: string;
  /** What the pot holds of it, USD. */
  usd: number;
  /** Network fee of one buy paid with it, USD. */
  feeUsd: number;
}

export interface FeeFloor {
  /** The assets this batch spends; the others stay in the pot until they can pay for a buy of their own. */
  spend: string[];
  /** The smallest leg of the batch, USD: every asset's part of it pays at most `maxFeePct` in fees. */
  minLegUsd: number;
}

/**
 * Which input assets a batch spends, and its smallest leg. A leg buys one token with a part of every asset the batch spends,
 * one swap each, and each swap has to stay within the fee limit on its own: the smallest leg is set by the asset that can
 * pay for the fewest legs. An asset that can't pay for as many legs as the batch wants (up to what the best-funded asset
 * can) stays in the pot, so a little of a second coin never holds back the rest. Null: no asset can pay for one leg.
 */
export function feeFloor(assets: AssetFee[], maxFeePct: number, legsWanted: number): FeeFloor | null {
  const rated = assets
    .map((a) => {
      const min = minBuyUsd(a.feeUsd, maxFeePct);
      // How many legs this asset alone can pay for within the limit.
      return { ...a, min, legs: min > 0 ? a.usd / min : Number.POSITIVE_INFINITY };
    })
    .filter((a) => a.usd > 0)
    .sort((x, y) => y.legs - x.legs);
  const best = rated[0];
  if (!best || best.legs < 1) return null;
  const wanted = Math.max(1, Math.min(Math.floor(best.legs), legsWanted));
  const spend = rated.filter((a) => a.legs >= wanted);
  return { spend: spend.map((a) => a.asset), minLegUsd: legFloor(spend, maxFeePct) };
}

/** The smallest leg of a batch spending `assets`, USD: the batch over the fewest legs one of its assets can pay for. */
export function legFloor(assets: AssetFee[], maxFeePct: number): number {
  const batchUsd = assets.reduce((s, a) => s + a.usd, 0);
  let fewest = Number.POSITIVE_INFINITY;
  for (const a of assets) {
    const min = minBuyUsd(a.feeUsd, maxFeePct);
    if (min > 0) fewest = Math.min(fewest, a.usd / min);
  }
  return Number.isFinite(fewest) ? batchUsd / fewest : 0;
}
