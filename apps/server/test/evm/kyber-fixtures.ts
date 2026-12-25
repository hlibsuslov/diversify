import { readFileSync } from "node:fs";
import { decodeFunctionData, encodeFunctionData, getAddress } from "viem";
import type { Address, Hex } from "viem";
import { KYBER_SWAP_ABI, type KyberSwapIntent, type KyberSwapTx } from "../../src/chains/evm/kyber-guard.ts";
import { minOutFor } from "../../src/chains/evm/math.ts";

/**
 * Real KyberSwap answers, recorded on 2026-12-18 from the public aggregator API (GET /{chain}/api/v1/routes, then POST /{chain}/api/v1/route/build
 * with that routeSummary, slippage 100 bps, sender and recipient the throwaway address below): no key, no signature, nothing sent on chain.
 * The BSC TSLAon routes go through the pmm-1 market maker (RFQ) while the token's pools hold a few thousand dollars.
 */

export const WALLET: Address = getAddress("0x7e5f4552091a69125d5dfcb7b8c2659029395bdf");
export const ATTACKER: Address = getAddress("0x00000000000000000000000000000000000000bb");
export const SLIPPAGE_BPS = 100;

const USDC_ETH: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const TSLAON_ETH: Address = "0xf6b1117ec07684D3958caD8BEb1b302bfD21103f";
const USDT_BSC: Address = "0x55d398326f99059fF775485246999027B3197955";
const TSLAON_BSC: Address = "0x2494b603319d4D9F9715c9f4496d9E0364B59d93";

/** What each recording asked for: the chain, the tokens (null: the native coin) and the amount. */
export const CASES = {
  "eth-usdc-tslaon-10k": { chainId: 1, tokenIn: USDC_ETH, tokenOut: TSLAON_ETH, amountIn: 10_000_000_000n },
  "bsc-usdt-tslaon-10k": { chainId: 56, tokenIn: USDT_BSC, tokenOut: TSLAON_BSC, amountIn: 10_000n * 10n ** 18n },
  "bsc-usdt-tslaon-100": { chainId: 56, tokenIn: USDT_BSC, tokenOut: TSLAON_BSC, amountIn: 100n * 10n ** 18n },
  "eth-eth-usdc": { chainId: 1, tokenIn: null, tokenOut: USDC_ETH, amountIn: 10n ** 17n },
  "eth-usdc-eth": { chainId: 1, tokenIn: USDC_ETH, tokenOut: null, amountIn: 200_000_000n },
  "bsc-bnb-usdt": { chainId: 56, tokenIn: null, tokenOut: USDT_BSC, amountIn: 10n ** 18n },
  "bsc-usdt-bnb": { chainId: 56, tokenIn: USDT_BSC, tokenOut: null, amountIn: 500n * 10n ** 18n },
} as const satisfies Record<string, { chainId: number; tokenIn: Address | null; tokenOut: Address | null; amountIn: bigint }>;
export type CaseName = keyof typeof CASES;

export interface RoutesAnswer {
  code: number;
  message: string;
  requestId: string;
  data: { routerAddress: string; routeSummary: Record<string, unknown> & { amountOut: string; amountIn: string; route: { exchange: string }[][] } };
}
export interface BuildAnswer {
  code: number;
  data: { amountIn: string; amountOut: string; data: string; routerAddress: string; transactionValue: string };
}

export const fixture = <T = unknown>(name: string): T => JSON.parse(readFileSync(new URL(`../fixtures/kyber/${name}.json`, import.meta.url), "utf8")) as T;
export const routesOf = (name: CaseName) => fixture<RoutesAnswer>(`${name}.routes`);
export const buildOf = (name: CaseName) => fixture<BuildAnswer>(`${name}.build`);

/** The transaction as the venue hands it to the guard. */
export const txOf = (name: CaseName): KyberSwapTx => {
  const built = buildOf(name).data;
  return { to: built.routerAddress, data: built.data, value: built.transactionValue, chainId: CASES[name].chainId };
};

/** What the guard holds the build to: the route's output less the strategy's slippage, as the venue computes it. */
export const intentOf = (name: CaseName, over: Partial<KyberSwapIntent> = {}): KyberSwapIntent => {
  const c = CASES[name];
  return {
    chainId: c.chainId,
    wallet: WALLET,
    tokenIn: c.tokenIn,
    tokenOut: c.tokenOut,
    amountIn: c.amountIn,
    minOut: minOutFor(BigInt(routesOf(name).data.routeSummary.amountOut), SLIPPAGE_BPS),
    ...over,
  };
};

export interface Execution {
  callTarget: Address;
  approveTarget: Address;
  targetData: Hex;
  desc: {
    srcToken: Address;
    dstToken: Address;
    srcReceivers: Address[];
    srcAmounts: bigint[];
    feeReceivers: Address[];
    feeAmounts: bigint[];
    dstReceiver: Address;
    amount: bigint;
    minReturnAmount: bigint;
    flags: bigint;
    permit: Hex;
  };
  clientData: Hex;
}

/** The recorded transaction with one field of its call changed and the calldata encoded again: what a hostile API could send. */
export function tampered(name: CaseName, change: (execution: Execution, tx: KyberSwapTx) => void): KyberSwapTx {
  const tx = { ...txOf(name) };
  const decoded = decodeFunctionData({ abi: KYBER_SWAP_ABI, data: tx.data as Hex });
  const execution = structuredClone(decoded.args[0]) as unknown as Execution;
  change(execution, tx);
  tx.data = encodeFunctionData({ abi: KYBER_SWAP_ABI, functionName: "swap", args: [execution as never] });
  return tx;
}

/**
 * Builds that pay another address than the sender, recorded on 2026-12-25 from the public API: for each case one GET /routes, then
 * POST /route/build twice with that routeSummary and slippage 100 bps, once with recipient = sender and once with the recipient below.
 * Senders and the recipient are public addresses of others; nothing was signed or sent. Simulated the same minutes with eth_simulateV1
 * (bsc-dataseed.binance.org, ethereum-rpc.publicnode.com; the sender's stable balance and allowance set by state override): in 7 of the 8
 * the output arrived at the recipient and nothing at the sender, the call reverted with "Return amount is not enough" when
 * minReturnAmount was doubled, and also when dstReceiver was set back to the sender while the executor still paid the recipient (the
 * router measures at dstReceiver). bsc-usdt-cake-100 (a prop AMM's quote, three minutes old by then) reverted with "Call failed" for
 * the sender's build and the recipient's alike.
 */
export const PAID: Address = getAddress("0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045");
const SENDER = { 1: getAddress("0xAb5801a7D398351b8bE11C439e05C5B3259aeC9B"), 56: getAddress("0x8894E0a0c962CB723c1976a4421c95949bE2D4E3") } as const;
export const RECIPIENT_CASES = [
  "bsc-usdt-cake-10",
  "bsc-usdt-cake-100",
  "bsc-usdt-tslaon-10",
  "bsc-usdt-tslaon-100",
  "eth-usdc-link-10",
  "eth-usdc-link-100",
  "eth-usdc-tslaon-10",
  "eth-usdc-tslaon-100",
] as const;
export type RecipientCase = (typeof RECIPIENT_CASES)[number];

/** One recorded pair: the transaction built for the sender and the one built for the recipient, and what the guard holds each to. */
export function recipientCase(name: RecipientCase) {
  const chainId = name.startsWith("eth") ? 1 : 56;
  const summary = fixture<RoutesAnswer>(`recipient/${name}.routes`).data.routeSummary as RoutesAnswer["data"]["routeSummary"] & {
    tokenIn: Address;
    tokenOut: Address;
  };
  const tx = (who: "to-sender" | "to-recipient"): KyberSwapTx => {
    const built = fixture<BuildAnswer>(`recipient/${name}.${who}.build`).data;
    return { to: built.routerAddress, data: built.data, value: built.transactionValue, chainId };
  };
  const intent: KyberSwapIntent = {
    chainId,
    wallet: SENDER[chainId],
    tokenIn: getAddress(summary.tokenIn),
    tokenOut: getAddress(summary.tokenOut),
    amountIn: BigInt(summary.amountIn),
    minOut: minOutFor(BigInt(summary.amountOut), SLIPPAGE_BPS),
  };
  return { intent, toSender: tx("to-sender"), toRecipient: tx("to-recipient") };
}

export const executionOf = (tx: KyberSwapTx): Execution => decodeFunctionData({ abi: KYBER_SWAP_ABI, data: tx.data as Hex }).args[0] as unknown as Execution;
