import type { FeeLevel } from "../types.ts";
import type { EvmClient } from "./client.ts";
import type { FeeModel } from "./dexes.ts";

/**
 * Typical gas of one V3 single-hop swap. Measured with eth_estimateGas on the live routers (fresh recipient,
 * 2026-12-09): Uniswap V3 128k token-in / 148k native-in, Pancake V3 158k / 178k, V2 routers 110k-140k.
 * The approval (~50k) is not included.
 */
export const TYPICAL_SWAP_GAS = 150_000n;

/** Typical gas of the ERC-20 approve() a token-paid swap sends first (USDT, USDC: 45k–50k for a fresh allowance). */
export const TYPICAL_APPROVAL_GAS = 50_000n;
/** Gas of a send: the native coin's is fixed; an ERC-20 transfer is about 35-65k (65k when the recipient's balance slot is new). */
export const NATIVE_TRANSFER_GAS = 21_000n;
export const TOKEN_TRANSFER_GAS = 65_000n;

/** estimateSwapFee() is cached this long; sign() always reads fresh fees. */
export const FEE_CACHE_MS = 30_000;

const FEE_HISTORY_BLOCKS = 10;
const GWEI = 1_000_000_000n;
/**
 * Lowest priority tip economy pays on EIP-1559 chains. eth_feeHistory on mainnet (2026-12-09) shows the p10 reward at
 * ~180 wei and blocks about half full, so any positive tip is included; 0.01 gwei is a safe margin that adds about
 * 3% to a ~0.3 gwei base fee.
 */
export const ECONOMY_TIP_FLOOR = GWEI / 100n;

export interface Eip1559Fees {
  type: "eip1559";
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  /** What the tx actually pays per gas if the base fee stays where it is: base fee + tip. */
  effectiveGasPrice: bigint;
}
export interface LegacyFees {
  type: "legacy";
  gasPrice: bigint;
  effectiveGasPrice: bigint;
}
export type TxFees = Eip1559Fees | LegacyFees;

/** One read of the fee market; levels are derived from it without more RPC calls. */
export type FeeSnapshot =
  | { model: "eip1559" /** Base fee of the next block. */; baseFee: bigint; tips: Record<FeeLevel, bigint> }
  | { model: "gas-price"; prices: Record<FeeLevel, bigint> };

export function median(values: readonly bigint[]): bigint {
  if (values.length === 0) throw new Error("median of an empty list");
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return sorted[Math.floor(sorted.length / 2)] as bigint;
}

/**
 * Priority tips per level from eth_feeHistory rewards (one row per block, columns = percentiles 10, 50, 90):
 * - economy: median block p10, never below ECONOMY_TIP_FLOOR
 * - standard: median block p50 (at least economy)
 * - fast: median block p90 * 1.25 (at least standard)
 */
export function tipsFromHistory(rewards: readonly (readonly bigint[])[]): Record<FeeLevel, bigint> {
  const column = (i: number): bigint[] => rewards.map((row) => row[i] ?? 0n);
  const max = (a: bigint, b: bigint): bigint => (a > b ? a : b);
  if (rewards.length === 0) return { economy: ECONOMY_TIP_FLOOR, standard: ECONOMY_TIP_FLOOR, fast: ECONOMY_TIP_FLOOR };
  const economy = max(ECONOMY_TIP_FLOOR, median(column(0)));
  const standard = max(economy, median(column(1)));
  const fast = max(standard, (median(column(2)) * 5n) / 4n);
  return { economy, standard, fast };
}

/** maxFee = 2 * base fee + tip: survives ~6 full blocks of base fee growth, yet only base fee + tip is ever paid. */
export function eip1559Fees(baseFee: bigint, tip: bigint): Eip1559Fees {
  return {
    type: "eip1559",
    maxFeePerGas: 2n * baseFee + tip,
    maxPriorityFeePerGas: tip,
    effectiveGasPrice: baseFee + tip,
  };
}

/** Legacy-gas-price chains (BSC): economy = the network minimum, standard = eth_gasPrice, fast = standard * 1.5. */
export function gasPriceLevels(nodeGasPrice: bigint, minGasPrice: bigint): Record<FeeLevel, bigint> {
  const standard = nodeGasPrice > minGasPrice ? nodeGasPrice : minGasPrice;
  return { economy: minGasPrice, standard, fast: (standard * 3n) / 2n };
}

export function feesFor(snapshot: FeeSnapshot, level: FeeLevel): TxFees {
  if (snapshot.model === "eip1559") {
    const tip = snapshot.tips[level];
    if (tip === undefined) throw new Error(`Unknown fee level: ${String(level)}`);
    return eip1559Fees(snapshot.baseFee, tip);
  }
  const gasPrice = snapshot.prices[level];
  if (gasPrice === undefined) throw new Error(`Unknown fee level: ${String(level)}`);
  return { type: "legacy", gasPrice, effectiveGasPrice: gasPrice };
}

/**
 * Fees that can never pay more than `cap` per gas, or an error when the market is already too close to it. A capped EIP-1559 transaction
 * keeps room for the base fee to rise a quarter (two full blocks), so it doesn't sit unmined and hold the wallet's nonce.
 */
export function cappedFees(fees: TxFees, cap: bigint): TxFees {
  const need = fees.type === "eip1559" ? (fees.effectiveGasPrice * 5n) / 4n : fees.gasPrice;
  if (cap < need) throw new Error("The network fee rose above what this transaction may pay; its cost is checked again");
  return fees.type === "eip1559" && fees.maxFeePerGas > cap ? { ...fees, maxFeePerGas: cap } : fees;
}

export async function loadFeeSnapshot(client: EvmClient, model: FeeModel): Promise<FeeSnapshot> {
  if (model.type === "gas-price") {
    return { model: "gas-price", prices: gasPriceLevels(await client.getGasPrice(), model.minGasPrice) };
  }
  const history = await client.getFeeHistory({
    blockCount: FEE_HISTORY_BLOCKS,
    rewardPercentiles: [10, 50, 90],
  });
  const baseFee = history.baseFeePerGas[history.baseFeePerGas.length - 1];
  if (baseFee === undefined || history.reward === undefined) {
    throw new Error("RPC returned an empty eth_feeHistory; cannot price the transaction");
  }
  return { model: "eip1559", baseFee, tips: tipsFromHistory(history.reward) };
}
