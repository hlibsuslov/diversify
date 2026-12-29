import { decodeFunctionData, encodeFunctionData, zeroAddress } from "viem";
import type { Abi, Hex } from "viem";
import { NATIVE } from "@diversify/shared";
import { erc20Abi, swapRouterAbi, v3FactoryAbi, v3QuoterAbi } from "../../src/chains/evm/abis.ts";
import { EVM_CHAIN_CONFIG, type V3Dex } from "../../src/chains/evm/dexes.ts";
import type { FakeContract } from "./fake-chain.ts";

/** What a wallet of the fake BNB Smart Chain trades on (send-world.ts): one PancakeSwap V3 pool a pair, USDT for a $1 token or the $600 coin. */
const cfg = EVM_CHAIN_CONFIG.bsc;
const dex = cfg.dexes.find((d): d is V3Dex => d.kind === "v3")!; // PancakeSwap V3 is listed there
const lower = (s: string) => s.toLowerCase();
export const USDT = lower(cfg.stables[0]!.address);
export const BOUGHT = `0x${"b0".repeat(20)}`;
export const POOL = `0x${"90".repeat(20)}`;
export const WBNB = lower(cfg.wrappedNative.address);
const COIN_USD = 600n;

/** What a transaction does beside moving money out of the wallet. */
export interface VenueCall {
  moves: { asset: string; amount: bigint; to: string }[];
  gains?: { asset: string; amount: bigint };
  allows?: bigint;
}

const bought = (path: string) => (lower(path).endsWith(WBNB.slice(2)) ? NATIVE : BOUGHT);
const paysFor = (path: string, amountIn: bigint) => (bought(path) === NATIVE ? amountIn / COIN_USD : amountIn);

export function venueContracts(held: (asset: string) => bigint, allowance: () => bigint): Record<string, FakeContract> {
  const token = (address: string, symbol: string): FakeContract => ({
    abi: erc20Abi as Abi,
    fns: { symbol: () => symbol, name: () => symbol, decimals: () => 18, balanceOf: () => held(address), allowance, approve: () => true, transfer: () => true },
  });
  const known = [USDT, BOUGHT, WBNB];
  return {
    [USDT]: token(USDT, "USDT"),
    [BOUGHT]: token(BOUGHT, "BOUGHT"),
    [WBNB]: token(WBNB, "WBNB"),
    [dex.factory]: {
      abi: v3FactoryAbi as Abi,
      fns: {
        getPool: ([a, b, fee]) => {
          const pair = [lower(String(a)), lower(String(b))];
          return Number(fee) === dex.feeTiers[0] && pair.includes(USDT) && pair.every((t) => known.includes(t)) ? POOL : zeroAddress;
        },
      },
    },
    [dex.quoter]: {
      abi: v3QuoterAbi as Abi,
      // A path of one pool: token, fee, token.
      fns: { quoteExactInput: ([path, amountIn]) => [String(path).length === 88 ? paysFor(String(path), amountIn as bigint) : 0n, [], [], 82_000n] },
    },
  };
}

/** The venue's side of a transaction; null: it is not for the venue. */
export function venueCall(to: string, data: Hex | undefined): VenueCall | null {
  if (lower(to) === USDT && data) {
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data });
    return functionName === "approve" ? { moves: [], allows: args[1] } : null;
  }
  if (lower(to) !== lower(dex.router) || !data) return null;
  const outer = decodeFunctionData({ abi: swapRouterAbi, data });
  const call = outer.functionName === "multicall" ? decodeFunctionData({ abi: swapRouterAbi, data: outer.args[0][0]! }) : outer;
  if (call.functionName !== "exactInput") throw new Error(`the fake venue does not serve ${call.functionName}`);
  const [{ path, amountIn }] = call.args;
  return { moves: [{ asset: USDT, amount: amountIn, to: POOL }], gains: { asset: bought(path), amount: paysFor(path, amountIn) } };
}

export const approveData = (to: string, amount: bigint): Hex => encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [to as Hex, amount] });
