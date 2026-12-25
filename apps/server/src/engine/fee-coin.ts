import { CHAINS, NATIVE, type NeedsGas } from "@diversify/shared";
import type { ChainRegistry } from "../chains/registry.ts";
import { WSOL_MINT } from "../chains/solana/balances.ts";
import type { ChainDriver, FeeLevel } from "../chains/types.ts";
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
  const token = isRemoteLane(s) ? "*" : s.triggerAssets.find((a) => a !== NATIVE);
  if (await refillsItself(store, driver, { token, feeLevel: s.feeLevel }, wallet, held)) return null;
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

/**
 * Whether the batch's own refill (scheduler.coinFor) can start: the pot pays in tokens (`token`: one of them) and the coin left covers
 * its approval and swap.
 */
export async function refillsItself(
  store: Store,
  driver: ChainDriver,
  pot: { token: string | undefined; feeLevel: string },
  wallet: Pick<WalletRow, "address">,
  held: bigint,
): Promise<boolean> {
  if (held === 0n || !pot.token || pot.token === NATIVE || !store.getSettings().gasTopUp.enabled) return false;
  try {
    const rent = driver.kind === "solana" ? ((await driver.accountSetupCost?.(wallet.address, WSOL_MINT)) ?? 0n) : 0n;
    return held >= (await buyFee(driver, pot.feeLevel as FeeLevel, pot.token, { vault: false })) + rent;
  } catch {
    return false;
  }
}

/** What a batch may count on of its wallet's coin (scheduler.coinFor). */
export interface CoinBudget {
  /** On the wallet, with the refills on their way to it and without the fees of the buys already planned on it. */
  native: bigint;
  /** What a buy has to find before it starts (executor.clampToBalance): a quarter of the reserve. */
  floor: bigint;
  /** Network fee of one leg, bought with every asset the batch spends. */
  perLeg: bigint;
  /** What a refill's own approval and swap pay. */
  refillFee: bigint;
  /** What the largest transaction must find beyond its fee when it is signed (ChainDriver.signingRoom). */
  room: bigint;
}

/**
 * How many legs `coin` pays for, one after another: each starts only with the floor left, and its transaction must find its fee and the
 * signing room. One rule with the executor, so a leg planned is not refused for coin unless fees rose since.
 */
export function legsCoinPaysFor(coin: bigint, b: Pick<CoinBudget, "floor" | "perLeg" | "room">): number {
  if (coin < b.floor || coin < b.perLeg + b.room) return 0;
  if (b.perLeg <= 0n) return Number.POSITIVE_INFINITY;
  const started = (coin - b.floor) / b.perLeg + 1n;
  const signed = (coin - b.room) / b.perLeg;
  return Number(started < signed ? started : signed);
}

/**
 * The chain's coin other steps of this wallet will bring and take: the refills planned and not yet over (what each was sized to
 * bring), and the fees of the buys not yet over. Two strategies that share a wallet read one balance; without this both would plan
 * the same refill, and each would count on coin the other's buys spend.
 */
export async function coinInFlight(store: Store, driver: ChainDriver, walletId: string): Promise<{ coming: bigint; going: bigint }> {
  let [coming, going] = [0n, 0n];
  for (const e of store.executionsByStatus(["pending", "quoted", "simulated", "signed", "submitted"])) {
    if (e.walletId !== walletId || e.params.simulated === true) continue;
    if (e.kind !== "gas_topup" && e.kind !== "auto_buy" && e.kind !== "manual_buy") continue;
    if (e.kind === "gas_topup" && typeof e.params.coinOut === "string") coming += BigInt(e.params.coinOut);
    const level = (typeof e.params.feeLevel === "string" ? e.params.feeLevel : "standard") as FeeLevel;
    going += await buyFee(driver, level, e.assetIn, { vault: false, transfers: e.toAddress ? 1 : 0 });
  }
  return { coming, going };
}
