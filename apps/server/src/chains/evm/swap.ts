import { NATIVE } from "@diversify/shared";
import { encodeFunctionData, isHex } from "viem";
import type { Address, Hex } from "viem";
import { z } from "zod";
import type { PreparedTx, SwapQuote } from "../types.ts";
import { erc20Abi, permit2Abi, swapRouter02Abi, swapRouterAbi, v2RouterAbi } from "./abis.ts";
import type { Dex, EvmChainConfig } from "./dexes.ts";
import { encodeV3Path, toAddress } from "./math.ts";

/** Quotes older than this are refused by buildSwap. */
export const QUOTE_MAX_AGE_MS = 60_000;
/**
 * SwapRouter02 sentinel for "this router" as an exactInput recipient (Constants.ADDRESS_THIS = address(2) in
 * https://github.com/Uniswap/swap-router-contracts/blob/main/contracts/libraries/Constants.sol ; MSG_SENDER = address(1)).
 * The classic SwapRouter has no sentinels: it needs the router's own address.
 */
export const ADDRESS_THIS: Address = "0x0000000000000000000000000000000000000002";
export const SWAP_DEADLINE_SECONDS = 300;

/** SwapQuote.payload for the EVM driver: JSON-serialisable, no bigints. */
export const swapPayloadSchema = z.object({
  v: z.literal(1),
  kind: z.enum(["v2", "v3"]),
  /** Token addresses in swap order; the first is the wrapped native when the input is the native coin. */
  path: z.array(z.string()).min(2).max(4),
  /** V3 fee tiers, one per hop; empty for V2. */
  fees: z.array(z.number().int()),
  /** The input is the native coin: the path starts with the wrapped native and msg.value carries the amount. */
  nativeIn: z.boolean(),
  /** The output is the native coin: the path ends with the wrapped native, which the swap unwraps to the recipient. */
  nativeOut: z.boolean(),
});
export type SwapPayload = z.infer<typeof swapPayloadSchema>;

/** PreparedTx.payload for the EVM driver. `value` and `gas` are decimal strings. */
export const txPayloadSchema = z.object({
  to: z.string(),
  data: z.string(),
  value: z.string().regex(/^\d+$/),
  gas: z.string().regex(/^\d+$/).optional(),
});
export type EvmTxPayload = z.infer<typeof txPayloadSchema>;

/**
 * Everything buildSwap (custodial and vault) checks before encoding: quote age, amounts, a configured DEX, and that
 * the payload really describes this quote (the path starts and ends at the quote's assets, native sides match).
 */
export function checkedQuote(cfg: EvmChainConfig, chainName: string, quote: SwapQuote): { dex: Dex; payload: SwapPayload } {
  const age = Date.now() - quote.quotedAt;
  if (age > QUOTE_MAX_AGE_MS) {
    throw new Error(`Quote is ${Math.round(age / 1000)}s old (limit ${QUOTE_MAX_AGE_MS / 1000}s); request a new one`);
  }
  if (quote.amountIn <= 0n) throw new Error("Quote has no input amount");
  if (quote.minOut <= 0n) throw new Error("Quote has a zero minimum output; refusing to build an unprotected swap");

  const dex = cfg.dexes.find((d) => d.id === quote.dex);
  if (!dex) throw new Error(`Quote DEX "${quote.dex}" is not configured on ${chainName}`);
  const payload = swapPayloadSchema.parse(quote.payload);
  const nativeIn = quote.assetIn === NATIVE;
  const nativeOut = quote.assetOut === NATIVE;
  const wrapped = cfg.wrappedNative.address.toLowerCase();
  const expectedFirst = nativeIn ? wrapped : quote.assetIn.toLowerCase();
  const expectedLast = nativeOut ? wrapped : quote.assetOut.toLowerCase();
  if (
    payload.nativeIn !== nativeIn ||
    payload.nativeOut !== nativeOut ||
    payload.path[0]?.toLowerCase() !== expectedFirst ||
    payload.path[payload.path.length - 1]?.toLowerCase() !== expectedLast
  ) {
    throw new Error("Quote payload does not match the quote's assets");
  }
  return { dex, payload };
}

export interface ParsedTx {
  to: Address;
  data: Hex;
  value: bigint;
  gas: bigint | undefined;
}

export function parseTxPayload(payload: unknown): ParsedTx {
  const p = txPayloadSchema.parse(payload);
  if (!isHex(p.data)) throw new Error("Invalid EVM tx payload: data is not hex");
  return { to: toAddress(p.to), data: p.data, value: BigInt(p.value), gas: p.gas === undefined ? undefined : BigInt(p.gas) };
}

function tx(label: string, to: Address, data: Hex, value: bigint, dependsOnPrevious: boolean): PreparedTx {
  const payload: EvmTxPayload = { to, data, value: value.toString() };
  return dependsOnPrevious ? { label, payload, dependsOnPrevious } : { label, payload };
}

export function approveTx(label: string, token: Address, spender: Address, amount: bigint, dependsOnPrevious: boolean): PreparedTx {
  const data = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] });
  return tx(label, token, data, 0n, dependsOnPrevious);
}

/** Permit2.approve: the router may pull `amount` of `token` from the wallet until `expiration` (unix seconds). Never unlimited: the caller passes the swap's own amount. */
export function permit2ApproveTx(
  permit2: Address,
  token: Address,
  spender: Address,
  amount: bigint,
  expiration: number,
  dependsOnPrevious: boolean,
): PreparedTx {
  if (amount >= 2n ** 160n) throw new Error("The amount does not fit a Permit2 allowance");
  const data = encodeFunctionData({ abi: permit2Abi, functionName: "approve", args: [token, spender, amount, expiration] });
  return tx("permit2-approve", permit2, data, 0n, dependsOnPrevious);
}

/** A transaction whose calldata comes ready-made (the Uniswap Trading API's swap, after the guard has read it). */
export function callTx(label: string, to: Address, data: Hex, value: bigint, dependsOnPrevious: boolean): PreparedTx {
  return tx(label, to, data, value, dependsOnPrevious);
}

export function transferTx(asset: Address | "native", to: Address, amount: bigint): PreparedTx {
  if (asset === "native") return tx("transfer", to, "0x", amount, false);
  const data = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] });
  return tx("transfer", asset, data, 0n, false);
}

export interface SwapCall {
  dex: Dex;
  payload: SwapPayload;
  amountIn: bigint;
  minOut: bigint;
  recipient: Address;
  /** Unix seconds. */
  deadline: bigint;
}

/**
 * Calldata for the swap itself. V2 always uses the fee-on-transfer variants (they work for plain tokens too).
 * Native input is paid through msg.value: the V2 router and the V3 routers wrap it themselves.
 * Native output: V2 has a dedicated function; V3 swaps into the router, then unwrapWETH9 pays the recipient in
 * the same multicall (minOut is enforced twice: by exactInput and by unwrapWETH9's amountMinimum).
 */
export function swapCall(call: SwapCall): { to: Address; data: Hex; value: bigint } {
  const { dex, payload, amountIn, minOut, recipient, deadline } = call;
  if (payload.nativeIn && payload.nativeOut) throw new Error("A swap cannot have the native coin on both sides");
  const path = payload.path.map(toAddress);
  const value = payload.nativeIn ? amountIn : 0n;

  if (dex.kind === "v2") {
    if (payload.kind !== "v2") throw new Error(`Quote payload is ${payload.kind} but ${dex.id} is a V2 DEX`);
    const data = payload.nativeIn
      ? encodeFunctionData({
          abi: v2RouterAbi,
          functionName: "swapExactETHForTokensSupportingFeeOnTransferTokens",
          args: [minOut, path, recipient, deadline],
        })
      : payload.nativeOut
        ? encodeFunctionData({
            abi: v2RouterAbi,
            functionName: "swapExactTokensForETHSupportingFeeOnTransferTokens",
            args: [amountIn, minOut, path, recipient, deadline],
          })
        : encodeFunctionData({
            abi: v2RouterAbi,
            functionName: "swapExactTokensForTokensSupportingFeeOnTransferTokens",
            args: [amountIn, minOut, path, recipient, deadline],
          });
    return { to: dex.router, data, value };
  }

  if (payload.kind !== "v3") throw new Error(`Quote payload is ${payload.kind} but ${dex.id} is a V3 DEX`);
  const encodedPath = encodeV3Path(path, payload.fees);

  if (dex.routerKind === "swaprouter") {
    const exact = encodeFunctionData({
      abi: swapRouterAbi,
      functionName: "exactInput",
      args: [
        {
          path: encodedPath,
          recipient: payload.nativeOut ? dex.router : recipient,
          deadline,
          amountIn,
          amountOutMinimum: minOut,
        },
      ],
    });
    if (!payload.nativeOut) return { to: dex.router, data: exact, value };
    const unwrap = encodeFunctionData({ abi: swapRouterAbi, functionName: "unwrapWETH9", args: [minOut, recipient] });
    const data = encodeFunctionData({ abi: swapRouterAbi, functionName: "multicall", args: [[exact, unwrap]] });
    return { to: dex.router, data, value };
  }

  const exact = encodeFunctionData({
    abi: swapRouter02Abi,
    functionName: "exactInput",
    args: [{ path: encodedPath, recipient: payload.nativeOut ? ADDRESS_THIS : recipient, amountIn, amountOutMinimum: minOut }],
  });
  const steps = payload.nativeOut ? [exact, encodeFunctionData({ abi: swapRouter02Abi, functionName: "unwrapWETH9", args: [minOut, recipient] })] : [exact];
  const data = encodeFunctionData({ abi: swapRouter02Abi, functionName: "multicall", args: [deadline, steps] });
  return { to: dex.router, data, value };
}

export function swapTx(call: SwapCall, dependsOnPrevious: boolean): PreparedTx {
  const { to, data, value } = swapCall(call);
  return tx("swap", to, data, value, dependsOnPrevious);
}
