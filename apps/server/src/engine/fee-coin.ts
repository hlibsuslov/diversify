import { CHAINS, NATIVE, type NeedsGas } from "@diversify/shared";
import type { ChainRegistry } from "../chains/registry.ts";
import { WSOL_MINT } from "../chains/solana/balances.ts";
import type { ChainDriver } from "../chains/types.ts";
import type { Store, StrategyRow, WalletRow } from "../db/store.ts";
import { coinText } from "./coin-text.ts";
import { buyFee } from "./fees.ts";
import { isRemoteLane } from "./lanes.ts";

/** The coin the owner's settings keep on a wallet for fees. */
export const feeReserve = (store: Store, chain: WalletRow["chain"]): bigint => BigInt(store.getSettings().gasReserve[chain] ?? CHAINS[chain].defaultGasReserve);

/**
 * What a wallet that can't pay network fees is told, or null when it can, or its balance can't be read. The engine refills the coin by
 * swapping a part of the pot, and that swap pays a fee itself: with too little for it the first coin has to be sent by the owner.
 * `s` is the lane (a view of the strategy) whose wallet pays.
 */
export async function missingFeeCoin(store: Store, chains: ChainRegistry, s: StrategyRow): Promise<NeedsGas | null> {
  const wallet = store.getWallet(s.walletId);
  // A vault's operator pays its fees, and a wallet without a key signs nothing.
  if (!wallet?.hasKey || wallet.keySource === "contract") return null;
  const driver = chains.get(s.chain);
  const held = await driver.getBalance(wallet.address, NATIVE).catch(() => null);
  const reserve = feeReserve(store, s.chain);
  // The executor's own floor for starting a buy (clampToBalance).
  if (held === null || held >= reserve / 4n) return null;
  if (await refillsItself(store, driver, s, wallet, held)) return null;
  const coin = CHAINS[s.chain].nativeSymbol;
  const send = coinText(store, s.chain, NATIVE, reserve);
  return {
    chain: s.chain,
    walletId: wallet.id,
    address: wallet.address,
    held: held.toString(),
    send: reserve.toString(),
    message: `Not enough ${coin} for network fees: the wallet holds ${coinText(store, s.chain, NATIVE, held)}`,
    nextAction: `Send at least ${send} to ${wallet.address} (${CHAINS[s.chain].name}). The engine can't buy the first ${coin} from the pot: that swap pays a network fee too.`,
  };
}

/** Whether the batch's own refill (scheduler.gasTopUp) can start: the pot pays in tokens and the coin left covers its approval and swap. */
async function refillsItself(store: Store, driver: ChainDriver, s: StrategyRow, wallet: WalletRow, held: bigint): Promise<boolean> {
  const token = isRemoteLane(s) ? "*" : s.triggerAssets.find((a) => a !== NATIVE);
  if (held === 0n || !token || !store.getSettings().gasTopUp.enabled) return false;
  try {
    const rent = driver.kind === "solana" ? ((await driver.accountSetupCost?.(wallet.address, WSOL_MINT)) ?? 0n) : 0n;
    return held >= (await buyFee(driver, s.feeLevel, token, { vault: false })) + rent;
  } catch {
    return false;
  }
}
