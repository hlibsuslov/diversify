import { CHAINS, NATIVE, type ChainKey } from "@diversify/shared";
import type { ChainDriver } from "../chains/types.ts";
import type { PriceService } from "./prices.ts";

export interface OriginGasDeps {
  chains: { get(chain: ChainKey): ChainDriver };
  prices: Pick<PriceService, "limitValueUsd" | "limitGoodUntil">;
}

/** What a lane transfer's transactions cost on the chain they leave, by our own estimate. */
export interface OriginGas {
  approvalUsd: number;
  depositUsd: number;
  /** What one whole coin of the chain is worth, USD: above zero and read lately (limitValueUsd). */
  coinUsd: number;
  /** For how long that price still counts, ms. */
  priceLeftMs: number;
  /** The two transactions apart, in the coin's base units; the approval is 0 where the chain has none. */
  approval: bigint;
  deposit: bigint;
}

/**
 * What the transactions of this quote cost. Relay leaves the approval out where the allowance is already there; the checks accept only
 * a deposit, alone or after an approval, so anything else is counted with one and refused there.
 */
export function gasUsdOf(gas: OriginGas, quote: unknown): number {
  const steps = (quote as { steps?: unknown } | null)?.steps;
  const alone = Array.isArray(steps) && steps.length === 1 && (steps[0] as { id?: unknown } | null)?.id === "deposit";
  return gas.depositUsd + (alone ? 0 : gas.approvalUsd);
}

/**
 * How many times the estimate the limit must have room for before anything is signed: where the base fee floats, a transaction carries a
 * ceiling of about twice it (chains/evm/fees.ts) and is never signed with less.
 */
export const signingRoom = (chain: ChainKey): 1 | 2 => (chain === "ethereum" ? 2 : 1);

/**
 * The approval (where the chain has one) and the deposit, at the level they are signed with. A Relay deposit is one token transfer into
 * a contract, so it is taken as a send of the coin. Relay's own figure is compared with it and the larger one counts (verifyRelayQuote).
 * `fresh`: read the fee market now, for a signature, not up to 30 s ago. Null when the fee or a recent price can't be read: the caller
 * waits, it never counts that as free.
 */
export async function originGas(deps: OriginGasDeps, chain: ChainKey, asset: string, opts: { fresh?: boolean } = {}): Promise<OriginGas | null> {
  try {
    const driver = deps.chains.get(chain);
    const deposit = await (driver.estimateDeliveryFee ? driver.estimateDeliveryFee(asset, "standard", opts) : driver.estimateSwapFee("standard"));
    // After the deposit's: it takes the fee market that one has just read.
    const approval = driver.estimateApprovalFee ? await driver.estimateApprovalFee("standard") : 0n;
    const coin = 10n ** BigInt(CHAINS[chain].nativeDecimals);
    const coinUsd = await deps.prices.limitValueUsd(chain, NATIVE, coin);
    if (coinUsd === null || !(coinUsd > 0)) return null;
    return {
      approvalUsd: (Number(approval) / Number(coin)) * coinUsd,
      depositUsd: (Number(deposit) / Number(coin)) * coinUsd,
      coinUsd,
      priceLeftMs: deps.prices.limitGoodUntil(chain, NATIVE) - Date.now(),
      approval,
      deposit,
    };
  } catch {
    return null;
  }
}
