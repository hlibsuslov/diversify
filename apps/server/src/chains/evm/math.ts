import { isAddress } from "viem";
import type { Address, Hex } from "viem";

export const BPS = 10_000n;

/** Lowercase, validated EVM address. Mixed-case input must carry a correct EIP-55 checksum. */
export function toAddress(value: string): Address {
  if (!isAddress(value)) throw new Error(`Invalid EVM address: ${value}`);
  return value.toLowerCase() as Address;
}

export function minOutFor(expectedOut: bigint, slippageBps: number): bigint {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps >= 10_000) {
    throw new Error(`slippageBps must be an integer in [0, 9999], got ${slippageBps}`);
  }
  return (expectedOut * (BPS - BigInt(slippageBps))) / BPS;
}

/** Small trade used as the price baseline for impact: amountIn / 1000, at least 1 base unit. */
export function referenceAmount(amountIn: bigint): bigint {
  const ref = amountIn / 1000n;
  return ref > 0n ? ref : 1n;
}

/**
 * impact = max(0, 1 - (out / in) / (refOut / refIn)) * 10000, in integer math.
 * The ratio is floored, so the impact is rounded up (conservative). Null when the baseline is unusable.
 */
export function priceImpactBps(amountIn: bigint, out: bigint, refIn: bigint, refOut: bigint): number | null {
  if (amountIn <= 0n || refIn <= 0n || refOut <= 0n) return null;
  const ratioBps = (BPS * out * refIn) / (amountIn * refOut);
  return ratioBps >= BPS ? 0 : Number(BPS - ratioBps);
}

/** Uniswap V3 / PancakeSwap V3 packed path: token (20 bytes) | fee (3 bytes) | token | ... */
export function encodeV3Path(tokens: readonly string[], fees: readonly number[]): Hex {
  if (tokens.length < 2 || fees.length !== tokens.length - 1) {
    throw new Error(`V3 path needs n tokens and n-1 fees, got ${tokens.length} tokens and ${fees.length} fees`);
  }
  let out = "0x";
  tokens.forEach((token, i) => {
    out += toAddress(token).slice(2);
    const fee = fees[i];
    if (fee !== undefined) {
      if (!Number.isInteger(fee) || fee <= 0 || fee > 0xffffff) throw new Error(`Invalid V3 fee tier: ${fee}`);
      out += fee.toString(16).padStart(6, "0");
    }
  });
  return out as Hex;
}

/** 2500 -> "0.25%" */
export function feeLabel(fee: number): string {
  return `${fee / 10_000}%`;
}

/** Cartesian product of the fee options of every hop: [[500,3000],[100]] -> [[500,100],[3000,100]]. */
export function feeCombinations(options: readonly (readonly number[])[]): number[][] {
  let acc: number[][] = [[]];
  for (const hop of options) acc = acc.flatMap((prefix) => hop.map((fee) => [...prefix, fee]));
  return acc;
}

/**
 * Token paths worth quoting: direct, plus one hop through each intermediate (wrapped native, stables)
 * that is not already an end of the path.
 */
export function candidatePaths(tokenIn: Address, tokenOut: Address, intermediates: readonly Address[]): Address[][] {
  const paths: Address[][] = [[tokenIn, tokenOut]];
  const seen = new Set<Address>();
  for (const mid of intermediates) {
    if (mid === tokenIn || mid === tokenOut || seen.has(mid)) continue;
    seen.add(mid);
    paths.push([tokenIn, mid, tokenOut]);
  }
  return paths;
}
