import { decodeFunctionData, encodeFunctionData, getAddress, parseAbi } from "viem";
import type { Address, Hex } from "viem";
import { KYBER_NATIVE } from "./kyber-api.ts";

/**
 * The guard for the swap transaction KyberSwap's /route/build returns. Its calldata is not trusted: before anything is signed it is decoded and
 * has to be exactly the router's `swap` of the wallet's own input into the wallet's own output, with no fee, no permit and no other receiver.
 * The one receiver is the wallet, or, for a buy delivered directly, the recipient chosen for that buy (`intent.recipient`): exactly that
 * address, which the engine holds against the address book before it signs (2026-12-25).
 *
 * Pinned (read 2026-12-18):
 *  - the router, MetaAggregationRouterV2, the same address on Ethereum and BNB Chain. It is the `routerAddress` that
 *    GET aggregator-api.kyberswap.com/{ethereum,bsc}/api/v1/routes answered on both chains (in 14 live answers, and in the `routerAddress` of every
 *    /route/build); eth_getCode on publicnode's Ethereum and BSC RPCs returns code at it; its source is verified with a full match on Sourcify
 *    (sourcify.dev/server/v2/contract/{1,56}/0x6131...37b5, MetaAggregationRouterV2, solc 0.8.9; the entry points below are read from that source);
 *  - the executor (`callTarget`), the contract the router sends the input to and calls to do the swap, 0x8F10...f996 on both chains. It had code
 *    on both chains and was the one in every live build, but its source is NOT verified on Sourcify, and the router's `isWhitelist` is false for
 *    it (`swap`, unlike `swapGeneric`, does not read that list), so the pin rests on what the API answered, not on a published source. A new
 *    executor from Kyber is refused until it is looked at and added here.
 *
 * What the router itself enforces for `swap` (same source): the balance of the output token at `dstReceiver` rises by at least
 * `minReturnAmount` (so a token that takes a fee on transfer cannot deliver less unseen, at the wallet or at a recipient), the input sent to `srcReceivers` is at most `amount`, `msg.value` is `amount` for the native coin and 0 otherwise
 * unless the REQUIRES_EXTRA_ETH flag is set. The guard repeats those and adds what the router does not: whom the input goes to and that the
 * floor is the one our own quote asks for.
 *
 * Refused: every other entry point (swapGeneric, swapSimpleMode, anything else), any flag but the one every live answer carried, fees, a permit,
 * another recipient, another token, another amount, a floor below ours, another executor, bytes in the calldata the decoder does not read.
 * The route itself (`targetData`) is opaque to the guard: the router's balance check, not the route, is what protects the output.
 */

/** MetaAggregationRouterV2 by EVM chain id. */
export const KYBER_ROUTER: Readonly<Record<number, Address>> = {
  1: "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5",
  56: "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5",
};
/** The executors /route/build named, by EVM chain id (see above: not source-verified). */
export const KYBER_EXECUTORS: Readonly<Record<number, readonly Address[]>> = {
  1: ["0x8F10B468b06c6FD214B65F87778827F7D113f996"],
  56: ["0x8F10B468b06c6FD214B65F87778827F7D113f996"],
};
/**
 * The flags of every live build are 512 (0x200), a bit the router's source does not define; the router's own flags (partial fill, extra ETH,
 * claim, gas-token burn, simple swap, fee on destination, fee in bps, approve fund) are all below it. No flags at all is the same plain swap.
 */
const ALLOWED_FLAGS: readonly bigint[] = [0n, 0x200n];
/** Kyber's floor is the build's output (a unit under the route's) less the slippage, rounded down: at most one unit under ours. */
const FLOOR_ROUNDING = 1n;
const ZERO = "0x0000000000000000000000000000000000000000";

/** The entry point /route/build calls (selector 0xe21fd0e9), written from the router's verified source. */
export const KYBER_SWAP_ABI = parseAbi([
  "struct SwapDescriptionV2 { address srcToken; address dstToken; address[] srcReceivers; uint256[] srcAmounts; address[] feeReceivers; uint256[] feeAmounts; address dstReceiver; uint256 amount; uint256 minReturnAmount; uint256 flags; bytes permit; }",
  "struct SwapExecutionParams { address callTarget; address approveTarget; bytes targetData; SwapDescriptionV2 desc; bytes clientData; }",
  "function swap(SwapExecutionParams execution) payable returns (uint256 returnAmount, uint256 gasUsed)",
]);

export class KyberGuardError extends Error {
  /** A short stable code for the log and for tests. */
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "KyberGuardError";
    this.code = code;
  }
}

export interface KyberSwapIntent {
  chainId: number;
  wallet: Address;
  /** The ERC-20 spent; null: the chain's native coin (the transaction carries it as value). */
  tokenIn: Address | null;
  /** The ERC-20 bought; null: the chain's native coin. */
  tokenOut: Address | null;
  amountIn: bigint;
  /** The least the wallet must receive: our own floor, from the quote and the strategy's slippage. */
  minOut: bigint;
  /** Who the swap pays, for a buy delivered directly: the address chosen for it. Absent: the wallet. */
  recipient?: Address;
}

export interface KyberSwapTx {
  to: string;
  data: string;
  value: string;
  chainId: number;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** The swap's one receiver is the wallet, or exactly the recipient chosen for the buy. */
function assertPayee(dstReceiver: string, intent: KyberSwapIntent): void {
  if (same(dstReceiver, intent.recipient ?? intent.wallet)) return;
  throw new KyberGuardError("wrong_recipient", `The swap pays someone other than the ${intent.recipient ? "recipient chosen for this buy" : "wallet"}`);
}

function decodeSwap(data: Hex) {
  try {
    const execution = decodeFunctionData({ abi: KYBER_SWAP_ABI, data }).args[0];
    // Bytes the decoder does not read (trailing data, unused gaps) would still be part of what is signed.
    if (encodeFunctionData({ abi: KYBER_SWAP_ABI, functionName: "swap", args: [execution] }).toLowerCase() !== data.toLowerCase())
      throw new KyberGuardError("extra_bytes", "The calldata carries bytes the guard does not read");
    return execution;
  } catch (err) {
    if (err instanceof KyberGuardError) throw err;
    throw new KyberGuardError("not_swap", "The calldata is not a KyberSwap router swap call");
  }
}

/**
 * Throws KyberGuardError unless `tx` is the router's swap of exactly `intent.amountIn` that leaves at least `intent.minOut` with the wallet
 * (or the buy's recipient) and nothing with anyone else. Returns the least the transaction guarantees, and whom it pays, read from its bytes.
 */
export function assertSafeKyberSwap(tx: KyberSwapTx, intent: KyberSwapIntent): { guaranteedOut: bigint; executor: Address; recipient: Address } {
  const router = KYBER_ROUTER[intent.chainId];
  const executors = KYBER_EXECUTORS[intent.chainId];
  if (!router || !executors) throw new KyberGuardError("no_router", `No KyberSwap router is pinned for chain ${intent.chainId}`);
  if (tx.chainId !== intent.chainId) throw new KyberGuardError("wrong_chain", "The transaction is for another chain");
  if (!same(tx.to, router)) throw new KyberGuardError("wrong_router", `The transaction goes to ${tx.to}, not the KyberSwap router ${router}`);
  const nativeIn = intent.tokenIn === null;
  const nativeOut = intent.tokenOut === null;
  if (!/^\d+$/.test(tx.value) || BigInt(tx.value) !== (nativeIn ? intent.amountIn : 0n))
    throw new KyberGuardError("wrong_value", "The transaction's value is not the amount spent");

  const { callTarget, approveTarget, targetData, desc } = decodeSwap(tx.data as Hex);

  if (!executors.some((e) => same(e, callTarget)))
    throw new KyberGuardError("wrong_executor", `The swap runs through ${callTarget}, which is not a pinned KyberSwap executor`);
  if (!same(approveTarget, ZERO)) throw new KyberGuardError("approve_target", "The swap asks the router to approve a contract");
  if (targetData === "0x") throw new KyberGuardError("no_route", "The swap carries no route");

  const wantIn = nativeIn ? KYBER_NATIVE : intent.tokenIn!;
  const wantOut = nativeOut ? KYBER_NATIVE : intent.tokenOut!;
  if (!same(desc.srcToken, wantIn)) throw new KyberGuardError("wrong_token_in", "The swap spends a token other than the one asked for");
  if (!same(desc.dstToken, wantOut)) throw new KyberGuardError("wrong_token_out", "The swap buys a token other than the one asked for");
  if (same(desc.srcToken, desc.dstToken)) throw new KyberGuardError("same_token", "The swap's input and output are the same token");
  if (desc.amount !== intent.amountIn) throw new KyberGuardError("wrong_amount", `The swap spends ${desc.amount} instead of ${intent.amountIn}`);

  // The input goes to the executor and nowhere else (the native coin travels as the call's value, and is sent on by the router).
  if (nativeIn) {
    if (desc.srcReceivers.length !== 0 || desc.srcAmounts.length !== 0) throw new KyberGuardError("src_receivers", "A native-coin swap also moves tokens");
  } else if (
    desc.srcReceivers.length !== 1 ||
    desc.srcAmounts.length !== 1 ||
    !same(desc.srcReceivers[0]!, callTarget) ||
    desc.srcAmounts[0] !== intent.amountIn
  ) {
    throw new KyberGuardError("src_receivers", "The input is not sent, all of it, to the executor alone");
  }
  if (desc.feeReceivers.length !== 0 || desc.feeAmounts.length !== 0) throw new KyberGuardError("fee", "The swap takes a fee");
  assertPayee(desc.dstReceiver, intent);
  if (desc.permit !== "0x") throw new KyberGuardError("permit", "The swap carries a permit");
  if (!ALLOWED_FLAGS.includes(desc.flags)) throw new KyberGuardError("flags", `The swap sets flags ${desc.flags}, which the guard does not allow`);
  if (desc.minReturnAmount <= 0n || desc.minReturnAmount + FLOOR_ROUNDING < intent.minOut)
    throw new KyberGuardError("floor", `The swap guarantees ${desc.minReturnAmount}, below the approved minimum ${intent.minOut}`);
  return { guaranteedOut: desc.minReturnAmount, executor: getAddress(callTarget), recipient: getAddress(desc.dstReceiver) };
}

/** Whether the swap in `tx` pays `wallet` itself (false also for bytes that are no swap: the guard says why). */
export function kyberPaysWallet(tx: KyberSwapTx, wallet: string): boolean {
  try {
    return same(decodeSwap(tx.data as Hex).desc.dstReceiver, wallet);
  } catch {
    return false;
  }
}

/**
 * The last look, on the bytes that are about to be signed: a call of the pinned router is a `swap` that pays `payee` (the recipient the
 * transaction was built for, or the signer) and nobody else. The whole guard ran when it was built; this ties the signature to it.
 */
export function assertKyberPays(chainId: number, to: string, data: Hex, payee: string): void {
  const router = KYBER_ROUTER[chainId];
  if (!router || !same(to, router)) return;
  const paid = decodeSwap(data).desc.dstReceiver;
  if (!same(paid, payee)) throw new KyberGuardError("wrong_recipient", `The swap pays ${paid}, not the recipient it was built for`);
}
