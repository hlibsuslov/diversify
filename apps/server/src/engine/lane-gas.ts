import { CHAINS, NATIVE, type ChainKey } from "@diversify/shared";
import type { ChainDriver } from "../chains/types.ts";
import type { PriceService } from "./prices.ts";

export interface OriginGasDeps {
  chains: { get(chain: ChainKey): ChainDriver };
  prices: Pick<PriceService, "limitValueUsd">;
}

/** What a lane transfer's transactions cost on the chain they leave, by our own estimate. */
export interface OriginGas {
  usd: number;
  /** What one whole coin of the chain is worth, USD: above zero and read lately (limitValueUsd). */
  coinUsd: number;
  /** The two transactions apart, in the coin's base units; the approval is 0 where the chain has none. */
  approval: bigint;
  deposit: bigint;
}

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
    return { usd: (Number(deposit + approval) / Number(coin)) * coinUsd, coinUsd, approval, deposit };
  } catch {
    return null;
  }
}
