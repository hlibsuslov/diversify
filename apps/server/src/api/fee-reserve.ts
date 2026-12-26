import { NATIVE } from "@diversify/shared";
import type { App } from "../app.ts";
import type { ChainDriver } from "../chains/types.ts";
import type { WalletRow } from "../db/store.ts";
import { WSOL_MINT } from "../chains/solana/balances.ts";
import { DEFAULT_FEE_LEVEL, nativeFeeReserve } from "../engine/executor.ts";
import { buyFee } from "../engine/fees.ts";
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

/**
 * The chain's coin a manual buy needs kept: its swap, the approval before it and the send of what it bought to `toAddress`, by the
 * estimate every buy is planned with (buyFee), and the rent of the token accounts it opens (Solana, wrapping the coin included).
 */
export async function swapFeeReserve(
  app: App,
  w: WalletRow,
  buy: { assetIn: string; assetOut: string | null; toAddress: string | null },
  level = DEFAULT_FEE_LEVEL,
): Promise<bigint> {
  if (w.keySource === "contract") return 0n;
  const driver = app.chains.get(w.chain);
  try {
    const fee = await buyFee(driver, level, buy.assetIn, { vault: false, transfers: buy.toAddress ? 1 : 0, assetOut: buy.assetOut });
    const wraps = driver.kind === "solana" && (buy.assetIn === NATIVE || buy.assetOut === NATIVE);
    const accounts: [string, string][] = wraps ? [[w.address, WSOL_MINT]] : [];
    if (buy.assetOut && buy.assetOut !== NATIVE) for (const o of [w.address, ...(buy.toAddress ? [buy.toAddress] : [])]) accounts.push([o, buy.assetOut]);
    const rents = await Promise.all(accounts.map(async ([owner, asset]) => (await driver.accountSetupCost?.(owner, asset)) ?? 0n));
    return rents.reduce((a, b) => a + b, feeReserveOf(driver, { maxFee: fee }));
  } catch (err) {
    throw new HttpError(502, "no_estimate", `Can't estimate the network fee: ${(err as Error).message}`);
  }
}
