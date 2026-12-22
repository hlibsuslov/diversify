import { NATIVE, type ChainKey } from "@diversify/shared";
import type { ChainDriver } from "../chains/types.ts";
import type { PriceService } from "./prices.ts";

export interface OriginGasDeps {
  chains: { get(chain: ChainKey): ChainDriver };
  prices: Pick<PriceService, "valueUsd">;
}

/**
 * Our own estimate of what a lane transfer's transactions cost on the chain they leave, USD: the approval (where the chain has one) and
 * the deposit, at the level they are signed with. A Relay deposit is one token transfer into a contract, so it is taken as a send of
 * the coin. Relay's own figure is compared with it and the larger one counts (verifyRelayQuote). Null when the fee or the coin's price
 * can't be read: the caller waits, it never counts that as free.
 */
export async function originGasUsd(deps: OriginGasDeps, chain: ChainKey, asset: string): Promise<number | null> {
  try {
    const driver = deps.chains.get(chain);
    const deposit = driver.estimateDeliveryFee ? driver.estimateDeliveryFee(asset, "standard") : driver.estimateSwapFee("standard");
    const approval = driver.estimateApprovalFee ? driver.estimateApprovalFee("standard") : Promise.resolve(0n);
    const [a, b] = await Promise.all([deposit, approval]);
    return await deps.prices.valueUsd(chain, NATIVE, a + b);
  } catch {
    return null;
  }
}
