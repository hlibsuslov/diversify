import { decodeAbiParameters, decodeFunctionData, getAddress, parseAbi, parseAbiParameters, size, slice } from "viem";
import type { Address, Hex } from "viem";

/**
 * The guard for the swap transaction the Uniswap Trading API builds. Its calldata is not trusted: before anything is signed it is
 * decoded and has to be exactly a Universal Router swap of the wallet's own input into the wallet's own output.
 *
 * Sources (developers.uniswap.org, read December 2026):
 *  - the Universal Router address per chain, version 2.1.2, which the request pins with `x-universal-router-version`:
 *    /docs/trading/swapping-api/supported-chains (Ethereum 1 and BNB Chain 56 below);
 *  - the command table and `execute` entry points: /docs/protocols/universal-router/concepts/commands;
 *  - the argument layout of each command, including the `minHopPriceX36` array that V2/V3 swaps carry from 2.1.1 on:
 *    github.com/Uniswap/sdks, sdks/universal-router-sdk/src/utils/routerCommands.ts (V2V3_SWAP_COMMANDS_V2_1_1);
 *  - Permit2 at the same address on every chain except zkSync: /docs/protocols/permit2/overview.
 *
 * Allowed: PERMIT2_TRANSFER_FROM, WRAP_ETH, V2_SWAP_EXACT_IN, V3_SWAP_EXACT_IN, UNWRAP_WETH and SWEEP, none flagged allow-revert. The wallet
 * is the only recipient of anything; the router (ADDRESS_THIS) only holds what the next command moves on. Every other command (PERMIT2_PERMIT,
 * TRANSFER, PAY_PORTION, exact-output and V4 swaps, position managers, sub-plans) is refused, and with it any route this guard cannot read.
 * The request asks for V2 and V3 protocols only, so V4 never reaches it.
 *
 * It is a refusal-by-default reading of what the router will do: it checks where the money goes and the amounts, not the pools.
 */

export const UNIVERSAL_ROUTER_VERSION = "2.1.2";
/** Universal Router 2.1.2 by EVM chain id (supported-chains page). */
export const UNIVERSAL_ROUTER: Readonly<Record<number, Address>> = {
  1: "0x23617e59A5925b2A4Bf75d73ff6711cD0b29De85",
  56: "0xDc264714F68d84CF29BC605589405E78bDBE7C9f",
};
export const PERMIT2: Address = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
/** The Universal Router's stand-ins for the caller and for itself (Constants.sol: MSG_SENDER = address(1), ADDRESS_THIS = address(2)). */
const MSG_SENDER = "0x0000000000000000000000000000000000000001";
const ADDRESS_THIS = "0x0000000000000000000000000000000000000002";
const NATIVE_ADDRESS = "0x0000000000000000000000000000000000000000";

const EXECUTE_ABI = parseAbi([
  "function execute(bytes commands, bytes[] inputs, uint256 deadline) payable",
  "function execute(bytes commands, bytes[] inputs) payable",
]);

const COMMAND = {
  V3_SWAP_EXACT_IN: 0x00,
  PERMIT2_TRANSFER_FROM: 0x02,
  SWEEP: 0x04,
  V2_SWAP_EXACT_IN: 0x08,
  WRAP_ETH: 0x0b,
  UNWRAP_WETH: 0x0c,
} as const;

const V3_SWAP = parseAbiParameters("address recipient, uint256 amountIn, uint256 amountOutMin, bytes path, bool payerIsUser, uint256[] minHopPriceX36");
const V2_SWAP = parseAbiParameters("address recipient, uint256 amountIn, uint256 amountOutMin, address[] path, bool payerIsUser, uint256[] minHopPriceX36");
const TRANSFER_FROM = parseAbiParameters("address token, address recipient, uint160 amount");
const WRAP = parseAbiParameters("address recipient, uint256 amount");
const UNWRAP = parseAbiParameters("address recipient, uint256 amountMin");
const SWEEP = parseAbiParameters("address token, address recipient, uint256 amountMin");

/** The API builds a deadline 30 minutes ahead by default; anything much later is not a transaction we asked for. */
export const UNISWAP_MAX_DEADLINE_SEC = 40 * 60;

export class UniswapGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UniswapGuardError";
  }
}

export interface UniswapSwapIntent {
  chainId: number;
  wallet: Address;
  /** The ERC-20 spent; null: the chain's native coin (the transaction carries it as value). */
  tokenIn: Address | null;
  /** The ERC-20 bought; null: the chain's native coin (unwrapped by the router for the wallet). */
  tokenOut: Address | null;
  wrappedNative: Address;
  amountIn: bigint;
  /** The least the wallet must receive. */
  minOut: bigint;
  /** Unix seconds. */
  nowSec: number;
}

export interface UniswapSwapTx {
  to: string;
  from?: string | null | undefined;
  data: string;
  value: string;
  chainId: number;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The V3 path's tokens: 20-byte addresses with a 3-byte fee between each pair. */
function v3PathTokens(path: Hex): Address[] {
  const length = size(path);
  if (length < 43 || (length - 20) % 23 !== 0) throw new UniswapGuardError("A V3 path has an unexpected length");
  const tokens: Address[] = [];
  for (let offset = 0; offset < length; offset += 23) tokens.push(getAddress(slice(path, offset, offset + 20)));
  return tokens;
}

function decodeExecute(data: Hex): readonly [Hex, readonly Hex[], bigint | undefined] {
  try {
    return decodeFunctionData({ abi: EXECUTE_ABI, data }).args as readonly [Hex, readonly Hex[], bigint | undefined];
  } catch {
    throw new UniswapGuardError("The calldata is not a Universal Router execute call");
  }
}

/**
 * Throws UniswapGuardError unless `tx` is a Universal Router swap of exactly `intent.amountIn` that leaves at least `intent.minOut` with the
 * wallet and nothing with anyone else. Returns the least the transaction guarantees the wallet.
 */
export function assertSafeUniswapSwap(tx: UniswapSwapTx, intent: UniswapSwapIntent): { guaranteedOut: bigint } {
  const router = UNIVERSAL_ROUTER[intent.chainId];
  if (!router) throw new UniswapGuardError(`No Universal Router is pinned for chain ${intent.chainId}`);
  if (tx.chainId !== intent.chainId) throw new UniswapGuardError("The transaction is for another chain");
  if (!same(tx.to, router)) throw new UniswapGuardError(`The transaction goes to ${tx.to}, not the Universal Router ${router}`);
  if (tx.from && !same(tx.from, intent.wallet)) throw new UniswapGuardError("The transaction is from another wallet");
  const nativeIn = intent.tokenIn === null;
  const nativeOut = intent.tokenOut === null;
  if (!/^\d+$/.test(tx.value) || BigInt(tx.value) !== (nativeIn ? intent.amountIn : 0n))
    throw new UniswapGuardError("The transaction's value is not the amount spent");

  const [commands, inputs, deadline] = decodeExecute(tx.data as Hex);
  if (deadline !== undefined && (deadline < BigInt(intent.nowSec) || deadline > BigInt(intent.nowSec + UNISWAP_MAX_DEADLINE_SEC)))
    throw new UniswapGuardError("The transaction's deadline is not within the next forty minutes");
  const bytes = size(commands);
  if (bytes === 0 || bytes !== inputs.length) throw new UniswapGuardError("The commands and their inputs do not match");

  const toWallet = (recipient: string) => same(recipient, intent.wallet) || same(recipient, MSG_SENDER);
  const toRouter = (recipient: string) => same(recipient, ADDRESS_THIS) || same(recipient, router);
  const inputToken = nativeIn ? intent.wrappedNative : intent.tokenIn!;
  const outputToken = nativeOut ? intent.wrappedNative : intent.tokenOut!;

  let swaps = 0;
  let spent = 0n; // input the swaps use
  let heldInRouter = 0n; // input the router was given (pulled through Permit2, or wrapped from the value)
  let routerPaid = 0n; // input the swaps take from the router
  let direct = 0n; // the swaps' own minimums, paid to the wallet
  let delivered = 0n; // the minimums of the sweep or unwrap that pays the wallet
  let toRouterSwaps = 0;
  let deliveries = 0;

  for (let i = 0; i < bytes; i++) {
    const command = Number.parseInt(commands.slice(2 + 2 * i, 4 + 2 * i), 16);
    const input = inputs[i]!;
    try {
      switch (command) {
        case COMMAND.PERMIT2_TRANSFER_FROM: {
          const [token, recipient, amount] = decodeAbiParameters(TRANSFER_FROM, input);
          if (nativeIn || !same(token, intent.tokenIn!)) throw new UniswapGuardError("A transfer pulls a token other than the one being spent");
          if (!toRouter(recipient)) throw new UniswapGuardError("A transfer sends the wallet's tokens somewhere other than the router");
          heldInRouter += amount;
          break;
        }
        case COMMAND.WRAP_ETH: {
          const [recipient, amount] = decodeAbiParameters(WRAP, input);
          if (!nativeIn) throw new UniswapGuardError("The transaction wraps the native coin of a swap that does not spend it");
          if (!toRouter(recipient)) throw new UniswapGuardError("The wrapped coin goes somewhere other than the router");
          heldInRouter += amount;
          break;
        }
        case COMMAND.V3_SWAP_EXACT_IN:
        case COMMAND.V2_SWAP_EXACT_IN: {
          const [recipient, amountIn, amountOutMin, path, payerIsUser] =
            command === COMMAND.V3_SWAP_EXACT_IN ? decodeAbiParameters(V3_SWAP, input) : decodeAbiParameters(V2_SWAP, input);
          const tokens = typeof path === "string" ? v3PathTokens(path) : path;
          if (!same(tokens[0]!, inputToken) || !same(tokens[tokens.length - 1]!, outputToken))
            throw new UniswapGuardError("A swap's path does not run from the input to the output");
          if (payerIsUser && nativeIn) throw new UniswapGuardError("A swap pulls tokens from the wallet in a swap that spends the native coin");
          spent += amountIn;
          if (!payerIsUser) routerPaid += amountIn;
          // A swap that buys the native coin ends in wrapped native: paid straight to the wallet, the wallet would get WETH/WBNB
          // instead of the coin it bought. Only an unwrap (or a sweep of the coin itself) may deliver it.
          if (toWallet(recipient) && nativeOut) throw new UniswapGuardError("A swap pays the wrapped coin to the wallet instead of the native coin");
          if (toWallet(recipient)) direct += amountOutMin;
          else if (toRouter(recipient)) toRouterSwaps++;
          else throw new UniswapGuardError("A swap pays someone other than the wallet");
          swaps++;
          break;
        }
        case COMMAND.UNWRAP_WETH: {
          const [recipient, amountMin] = decodeAbiParameters(UNWRAP, input);
          if (!nativeOut) throw new UniswapGuardError("The transaction unwraps the native coin of a swap that does not buy it");
          if (!toWallet(recipient)) throw new UniswapGuardError("The unwrapped coin goes to someone other than the wallet");
          delivered += amountMin;
          deliveries++;
          break;
        }
        case COMMAND.SWEEP: {
          const [token, recipient, amountMin] = decodeAbiParameters(SWEEP, input);
          if (nativeOut ? !same(token, NATIVE_ADDRESS) : !same(token, outputToken))
            throw new UniswapGuardError("A sweep moves a token other than the one being bought");
          if (!toWallet(recipient)) throw new UniswapGuardError("A sweep pays someone other than the wallet");
          delivered += amountMin;
          deliveries++;
          break;
        }
        default:
          throw new UniswapGuardError(
            `The transaction uses the Universal Router command 0x${command.toString(16).padStart(2, "0")}, which this guard does not allow`,
          );
      }
    } catch (err) {
      if (err instanceof UniswapGuardError) throw err;
      throw new UniswapGuardError(`Command ${i + 1} cannot be read`);
    }
  }

  if (swaps === 0) throw new UniswapGuardError("The transaction contains no swap");
  if (spent !== intent.amountIn) throw new UniswapGuardError(`The swaps spend ${spent} instead of ${intent.amountIn}`);
  // What the router is given and what its swaps take from it are the same: nothing is left behind in it.
  if (heldInRouter !== routerPaid) throw new UniswapGuardError("The router is given a different amount than its swaps use");
  if (toRouterSwaps > 0 && deliveries === 0) throw new UniswapGuardError("A swap pays the router and nothing sends its output on to the wallet");
  const guaranteedOut = direct + delivered;
  // Each leg of a split route rounds its own minimum down: a unit per swap is the most that can be missing.
  if (guaranteedOut + BigInt(swaps) < intent.minOut)
    throw new UniswapGuardError(`The transaction guarantees ${guaranteedOut}, below the approved minimum ${intent.minOut}`);
  return { guaranteedOut };
}
