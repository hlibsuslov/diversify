import { NATIVE } from "@diversify/shared";
import type { App } from "../app.ts";
import type { ChainDriver } from "../chains/types.ts";
import type { WalletRow } from "../db/store.ts";
import { DEFAULT_FEE_LEVEL, nativeFeeReserve } from "../engine/executor.ts";
import { HttpError } from "./request.ts";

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
