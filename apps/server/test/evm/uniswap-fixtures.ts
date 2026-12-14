import { concat, encodeAbiParameters, encodeFunctionData, getAddress, parseAbi, parseAbiParameters, toHex } from "viem";
import type { Address, Hex } from "viem";
import { EVM_CHAIN_CONFIG } from "../../src/chains/evm/dexes.ts";
import { UNIVERSAL_ROUTER, type UniswapSwapIntent, type UniswapSwapTx } from "../../src/chains/evm/uniswap-guard.ts";

/** Universal Router 2.1.2 calldata as the Trading API builds it, written with the command layouts of the router's SDK (routerCommands.ts). */

export const cfg = EVM_CHAIN_CONFIG.ethereum;
export const WALLET: Address = getAddress("0x7e5f4552091a69125d5dfcb7b8c2659029395bdf");
export const ATTACKER: Address = getAddress("0x00000000000000000000000000000000000000bb");
export const ROUTER = UNIVERSAL_ROUTER[1]!;
export const WETH = cfg.wrappedNative.address;
export const USDC = cfg.stables[0]!.address;
export const DAI: Address = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
export const MSG_SENDER: Address = "0x0000000000000000000000000000000000000001";
export const ADDRESS_THIS: Address = "0x0000000000000000000000000000000000000002";
export const NOW = 1_900_000_000;
export const AMOUNT = 1_000_000n;
export const MIN_OUT = 990_000_000_000_000_000n;

const EXECUTE = parseAbi([
  "function execute(bytes commands, bytes[] inputs, uint256 deadline) payable",
  "function execute(bytes commands, bytes[] inputs) payable",
]);
const V3 = parseAbiParameters("address recipient, uint256 amountIn, uint256 amountOutMin, bytes path, bool payerIsUser, uint256[] minHopPriceX36");
const V2 = parseAbiParameters("address recipient, uint256 amountIn, uint256 amountOutMin, address[] path, bool payerIsUser, uint256[] minHopPriceX36");
const FROM = parseAbiParameters("address token, address recipient, uint160 amount");
const WRAP = parseAbiParameters("address recipient, uint256 amount");
const UNWRAP = parseAbiParameters("address recipient, uint256 amountMin");
const SWEEP = parseAbiParameters("address token, address recipient, uint256 amountMin");

export const v3Path = (...parts: (Address | number)[]): Hex => concat(parts.map((p) => (typeof p === "number" ? toHex(p, { size: 3 }) : p)));
export type Command = { id: number; input: Hex };
export const v3Swap = (recipient: Address, amountIn: bigint, min: bigint, payerIsUser: boolean, path = v3Path(USDC, 500, DAI)): Command => ({
  id: 0x00,
  input: encodeAbiParameters(V3, [recipient, amountIn, min, path, payerIsUser, []]),
});
export const v2Swap = (recipient: Address, amountIn: bigint, min: bigint, payerIsUser: boolean, path: Address[] = [USDC, DAI]): Command => ({
  id: 0x08,
  input: encodeAbiParameters(V2, [recipient, amountIn, min, path, payerIsUser, []]),
});
export const pull = (token: Address, recipient: Address, amount: bigint): Command => ({
  id: 0x02,
  input: encodeAbiParameters(FROM, [token, recipient, amount]),
});
export const wrap = (recipient: Address, amount: bigint): Command => ({ id: 0x0b, input: encodeAbiParameters(WRAP, [recipient, amount]) });
export const unwrap = (recipient: Address, min: bigint): Command => ({ id: 0x0c, input: encodeAbiParameters(UNWRAP, [recipient, min]) });
export const sweep = (token: Address, recipient: Address, min: bigint): Command => ({ id: 0x04, input: encodeAbiParameters(SWEEP, [token, recipient, min]) });

export interface TxOptions extends Omit<Partial<UniswapSwapTx>, "value"> {
  /** Unix seconds; null: the overload without a deadline. */
  deadline?: bigint | null;
  value?: bigint;
}

export function swapTx(commands: Command[], over: TxOptions = {}): UniswapSwapTx {
  const bytes = concat(commands.map((c) => toHex(c.id, { size: 1 })));
  const inputs = commands.map((c) => c.input);
  const data =
    over.deadline === null
      ? encodeFunctionData({ abi: EXECUTE, functionName: "execute", args: [bytes, inputs] })
      : encodeFunctionData({ abi: EXECUTE, functionName: "execute", args: [bytes, inputs, over.deadline ?? BigInt(NOW + 1800)] });
  const { deadline: _deadline, value, ...rest } = over;
  return { to: ROUTER, from: WALLET, chainId: 1, data, ...rest, value: (value ?? 0n).toString() };
}

export const intent = (over: Partial<UniswapSwapIntent> = {}): UniswapSwapIntent => ({
  chainId: 1,
  wallet: WALLET,
  tokenIn: USDC,
  tokenOut: DAI,
  wrappedNative: WETH,
  amountIn: AMOUNT,
  minOut: MIN_OUT,
  nowSec: NOW,
  ...over,
});
