import { decodeFunctionData, encodeErrorResult, pad, parseTransaction, toHex } from "viem";
import type { Hex } from "viem";
import { afterEach, describe, expect, it } from "vitest";
import type { PreparedTx, SwapQuote } from "../../src/chains/types.ts";
import { erc20Abi } from "../../src/chains/evm/abis.ts";
import { EVM_CHAIN_CONFIG } from "../../src/chains/evm/dexes.ts";
import { EvmDriver } from "../../src/chains/evm/index.ts";
import { parseTxPayload } from "../../src/chains/evm/swap.ts";
import { RpcError, rpcFeeHistory, startFakeRpc } from "./fake-rpc.ts";
import type { RpcHandler } from "./fake-rpc.ts";

/**
 * The EVM driver's side of an approval and the swap that follows it (issue #26, "Failures in the same run"):
 *
 * - An allowance belongs to the wallet and the router, so a swap uses it only when it also covers the other open buys the engine
 *   names (`allowance`); otherwise the swap approves that total, exactly, after a reset to 0 when it isn't 0. Never less than the
 *   swap itself, never unlimited.
 * - The swap after its approval reads state at the approval's block (`atBlock`): a node one block behind would see no allowance
 *   and call a sound swap "STF".
 * - It is signed above the approval's nonce (`minNonce`) even when the node asked for the pending count still counts that nonce as
 *   free; an explicit nonce (a replacement) is used as given.
 */

// Private key 0x...01 is a public test vector, never used for anything real.
const KEY_HEX = `0x${"0".repeat(63)}1`;
const KEY_ADDRESS = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf";
const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f";
const ROUTER = EVM_CHAIN_CONFIG.ethereum.dexes.find((d) => d.id === "uniswap-v3")!.router;
const GWEI = 1_000_000_000n;
const APPROVAL_BLOCK = 100n;

const uint = (n: bigint): Hex => pad(toHex(n), { size: 32 });
const errorAbi = [{ type: "error", name: "Error", inputs: [{ type: "string", name: "message" }] }] as const;
const stf = () => new RpcError("execution reverted", 3, encodeErrorResult({ abi: errorAbi, errorName: "Error", args: ["STF"] }));

const closers: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((s) => s.close()));
});

async function driverWith(handlers: Record<string, RpcHandler>) {
  const rpc = await startFakeRpc(handlers);
  closers.push(rpc);
  return { driver: new EvmDriver({ chain: "ethereum", rpcUrls: [rpc.url], confirmations: 3 }), rpc };
}

const gasHandlers: Record<string, RpcHandler> = {
  eth_feeHistory: () => rpcFeeHistory(GWEI, [0n, 50_000_000n, GWEI]),
  eth_gasPrice: () => "0x42c1d80",
};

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

describe("the swap after its approval reads the chain at the approval's block (ENA)", () => {
  /**
   * A node one block behind the one that returned the approval's receipt: "latest" is its state before the approval, where the
   * router can't pull the tokens (STF); at the approval's block the swap goes through.
   */
  const lagging = (): Record<string, RpcHandler> => {
    const atApproval = (block: unknown) => block === toHex(APPROVAL_BLOCK);
    return {
      ...gasHandlers,
      eth_getTransactionCount: () => "0x5",
      eth_call: ([, block]) => {
        if (!atApproval(block)) throw stf();
        return "0x";
      },
      eth_estimateGas: ([, block]) => {
        if (!atApproval(block)) throw stf();
        return "0x2dc6c";
      },
    };
  };
  /** The real swap calldata, built while the allowance already covered it (no approval in front). */
  const swapTx = async (): Promise<PreparedTx> => {
    const { driver } = await driverWith({ eth_call: () => uint(10n ** 30n) });
    const [swap, ...rest] = await driver.buildSwap(usdcToDai(), KEY_ADDRESS, KEY_ADDRESS);
    expect(rest).toEqual([]);
    return swap!;
  };

  it("simulate: the state before the approval says STF; at the approval's block the swap passes, call and estimate alike", async () => {
    const { driver, rpc } = await driverWith(lagging());
    const swap = await swapTx();
    expect(await driver.simulate(swap, KEY_ADDRESS)).toMatchObject({ ok: false, error: "STF" });
    const before = rpc.calls.length;
    expect(await driver.simulate(swap, KEY_ADDRESS, { atBlock: APPROVAL_BLOCK })).toMatchObject({ ok: true, error: null });
    const reads = rpc.calls.slice(before).filter((c) => c.method === "eth_call" || c.method === "eth_estimateGas");
    expect(reads.map((c) => [c.method, c.params[1]])).toEqual([
      ["eth_call", "0x64"],
      ["eth_estimateGas", "0x64"],
    ]);
  });

  it("sign: the gas estimate is read at the approval's block too, so it doesn't call the swap failing", async () => {
    const { driver } = await driverWith(lagging());
    const swap = await swapTx();
    const key = driver.parseSecret(KEY_HEX);
    await expect(driver.sign(swap, key)).rejects.toThrow(/would fail: STF/);
    const signed = await driver.sign(swap, key, { atBlock: APPROVAL_BLOCK });
    expect(parseTransaction(signed.raw as Hex).gas).toBe(225_000n); // 187 500 at the approval's block, plus 20%
  });

  it("a node that hasn't reached that block is an outage to retry, never a failed simulation", async () => {
    const { driver } = await driverWith({
      ...gasHandlers,
      eth_call: () => {
        throw new RpcError("header not found");
      },
    });
    await expect(driver.simulate(await swapTx(), KEY_ADDRESS, { atBlock: APPROVAL_BLOCK })).rejects.toThrow(/header not found/);
  });
});

describe("the swap after its approval is signed above the approval's nonce (LIT)", () => {
  const transfer: PreparedTx = { label: "transfer", payload: { to: DAI, data: "0x", value: "0" } };
  const nodeCounting = (pending: number) => driverWith({ ...gasHandlers, eth_estimateGas: () => "0x5208", eth_getTransactionCount: () => toHex(pending) });
  const nonceOf = async (pending: number, opts: { nonce?: number; minNonce?: number }) => {
    const { driver } = await nodeCounting(pending);
    const signed = await driver.sign(transfer, driver.parseSecret(KEY_HEX), opts);
    expect(signed.validity.nonce).toBe(parseTransaction(signed.raw as Hex).nonce);
    return signed.validity.nonce;
  };

  it("a node that still counts the approval's nonce as free can't make the swap reuse it", async () => {
    // The approval landed with nonce 5; the node asked for the pending count hasn't seen its block and answers 5.
    expect(await nonceOf(5, { minNonce: 6 })).toBe(6);
  });

  it("a node that is ahead wins: the floor never lowers the pending count", async () => {
    expect(await nonceOf(8, { minNonce: 6 })).toBe(8);
  });

  it("an explicit nonce (the replacement of a tx that looked expired) is used as given", async () => {
    expect(await nonceOf(8, { nonce: 3, minNonce: 6 })).toBe(3);
  });
});
