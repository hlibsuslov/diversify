import { CHAINS, NATIVE, type BatchCosts } from "@diversify/shared";
import type { ChainRegistry } from "../chains/registry.ts";
import type { FeeLevel } from "../chains/types.ts";
import type { Store, StrategyRow } from "../db/store.ts";
import { buyFee } from "./fees.ts";
import type { PriceService } from "./prices.ts";

/**
 * What a batch of buys costs in the chain's coin, by the same rules the scheduler and executor use: each buy's network fee (buyFee:
 * the swap, and an approval where the chain needs one; about 2.1× through a vault), the rent of the token accounts it opens
 * (accountSetupCost: refundable, not a fee), and the wallet's coin against the floor the executor keeps (a quarter of the reserve).
 * Reads only. Any value it can't read is null, never a guess.
 */
export async function batchCosts(
  deps: { store: Store; chains: ChainRegistry; prices: PriceService },
  s: StrategyRow,
  buys: { assetIn: string; token: string }[],
): Promise<BatchCosts> {
  const driver = deps.chains.get(s.chain);
  const wallet = deps.store.getWallet(s.walletId)!;
  const vault = wallet.keySource === "contract";
  const level = s.feeLevel as FeeLevel;
  let network = 0n;
  let feesKnown = true;
  for (const b of buys) {
    const fee = await buyFee(driver, level, b.assetIn, { vault }).catch(() => null);
    if (fee === null) feesKnown = false;
    else network += fee;
  }
  const detail = driver.estimateSwapFeeDetail ? await driver.estimateSwapFeeDetail(level).catch(() => null) : null;
  let rent = 0n;
  let newAccounts = 0;
  let rentKnown = true;
  if (driver.accountSetupCost && !vault) {
    for (const token of new Set(buys.map((b) => b.token))) {
      const cost = await driver.accountSetupCost(wallet.address, token).catch(() => null);
      if (cost === null) rentKnown = false;
      else if (cost > 0n) {
        rent += cost;
        newAccounts++;
      }
    }
  }
  const reserve = BigInt(deps.store.getSettings().gasReserve[s.chain] ?? CHAINS[s.chain].defaultGasReserve);
  const native = vault ? null : await driver.getBalance(wallet.address, NATIVE).catch(() => null);
  const usd = (v: bigint) => deps.prices.valueUsd(s.chain, NATIVE, v).catch(() => null);
  const needed = network + rent;
  const room = native === null ? null : native - reserve / 4n;
  return {
    swaps: buys.length,
    networkFeeNative: network.toString(),
    networkFeeUsd: feesKnown ? await usd(network) : null,
    baseFeePerSwapNative: detail ? detail.base.toString() : null,
    priorityFeePerSwapNative: detail ? detail.priority.toString() : null,
    feeEstimateStale: detail?.stale ?? false,
    rentNative: rent.toString(),
    rentUsd: rentKnown ? await usd(rent) : null,
    newAccounts,
    reserveNative: reserve.toString(),
    nativeBalance: native === null ? null : native.toString(),
    nativeShortfall: room === null || !feesKnown || !rentKnown ? null : (needed > room ? needed - room : 0n).toString(),
  };
}
