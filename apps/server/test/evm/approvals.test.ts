import { decodeFunctionData, pad, toHex } from "viem";
import type { Hex } from "viem";
import { afterEach, describe, expect, it } from "vitest";
import type { PreparedTx, SwapQuote } from "../../src/chains/types.ts";
import { erc20Abi } from "../../src/chains/evm/abis.ts";
import { EVM_CHAIN_CONFIG } from "../../src/chains/evm/dexes.ts";
import { EvmDriver } from "../../src/chains/evm/index.ts";
import { parseTxPayload } from "../../src/chains/evm/swap.ts";
import { startFakeRpc } from "./fake-rpc.ts";
import type { RpcHandler } from "./fake-rpc.ts";

/**
 * The EVM driver's side of an approval and the swap that follows it (issue #26, "Failures in the same run"):
 *
 * - An allowance belongs to the wallet and the router, so a swap uses it only when it also covers the other open buys the engine
 *   names (`allowance`); otherwise the swap approves that total, exactly, after a reset to 0 when it isn't 0. Never less than the
 *   swap itself, never unlimited.
 */

const KEY_ADDRESS = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf";
const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f";
const ROUTER = EVM_CHAIN_CONFIG.ethereum.dexes.find((d) => d.id === "uniswap-v3")!.router;

const uint = (n: bigint): Hex => pad(toHex(n), { size: 32 });

const closers: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((s) => s.close()));
});

async function driverWith(handlers: Record<string, RpcHandler>) {
  const rpc = await startFakeRpc(handlers);
  closers.push(rpc);
  return { driver: new EvmDriver({ chain: "ethereum", rpcUrls: [rpc.url], confirmations: 3 }), rpc };
}

/** 0.5 USDC → DAI through Uniswap V3. */
const usdcToDai = (amountIn = 500_000n): SwapQuote => ({
  dex: "uniswap-v3",
  assetIn: USDC,
  assetOut: DAI,
  amountIn,
  expectedOut: 499n * 10n ** 15n,
  minOut: 494n * 10n ** 15n,
  priceImpactBps: 1,
  route: "USDC → DAI (uniswap-v3 0.01%)",
  liquidityUsd: null,
  gasEstimate: null,
  payload: { v: 1, kind: "v3", path: [USDC, DAI], fees: [100], nativeIn: false, nativeOut: false },
  quotedAt: Date.now(),
});

const approved = (tx: PreparedTx | undefined) => {
  const { to, data } = parseTxPayload(tx?.payload);
  return { token: to, args: decodeFunctionData({ abi: erc20Abi, data }).args };
};

describe("an approval covers the wallet's other open buys of the token, not only this swap", () => {
  /** The router's current allowance for the wallet, as the token answers allowance(owner, router). */
  const withAllowance = (allowance: bigint) => driverWith({ eth_call: () => uint(allowance) });

  it("no allowance: one approval of the whole amount the engine names, then the swap", async () => {
    const { driver } = await withAllowance(0n);
    const txs = await driver.buildSwap(usdcToDai(), KEY_ADDRESS, KEY_ADDRESS, { allowance: 840_000n });
    expect(txs.map((t) => t.label)).toEqual(["approve", "swap"]);
    expect(approved(txs[0])).toEqual({ token: USDC, args: [ROUTER, 840_000n] });
  });

  it("an allowance that covers this swap but not the others is not used: reset to 0, approve the total (LIT/FT)", async () => {
    // Another open buy approved 0.84 USDC for both; using it for this 0.5 alone would leave the other's swap short.
    const { driver } = await withAllowance(500_000n);
    const txs = await driver.buildSwap(usdcToDai(), KEY_ADDRESS, KEY_ADDRESS, { allowance: 840_000n });
    expect(txs.map((t) => [t.label, t.dependsOnPrevious ?? false])).toEqual([
      ["approve-reset", false],
      ["approve", true],
      ["swap", true],
    ]);
    expect(approved(txs[0]).args).toEqual([ROUTER, 0n]);
    expect(approved(txs[1]).args).toEqual([ROUTER, 840_000n]);
  });

  it("an allowance that covers every open buy is used as it is: the swap alone", async () => {
    const { driver } = await withAllowance(840_000n);
    const txs = await driver.buildSwap(usdcToDai(), KEY_ADDRESS, KEY_ADDRESS, { allowance: 840_000n });
    expect(txs.map((t) => [t.label, t.dependsOnPrevious ?? false])).toEqual([["swap", false]]);
  });

  it("never approves less than the swap itself, nor anything near unlimited", async () => {
    const { driver } = await withAllowance(0n);
    const below = await driver.buildSwap(usdcToDai(), KEY_ADDRESS, KEY_ADDRESS, { allowance: 1n });
    expect(approved(below[0]).args).toEqual([ROUTER, 500_000n]);
    const own = await driver.buildSwap(usdcToDai(), KEY_ADDRESS, KEY_ADDRESS);
    expect(approved(own[0]).args).toEqual([ROUTER, 500_000n]);
    await expect(driver.buildSwap(usdcToDai(), KEY_ADDRESS, KEY_ADDRESS, { allowance: 2n ** 256n - 1n })).rejects.toThrow(/unlimited/);
  });
});
