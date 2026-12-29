import { BaseError, decodeFunctionData, encodeErrorResult, pad, parseTransaction, toHex } from "viem";
import type { Abi, Hex } from "viem";
import { afterEach, describe, expect, it } from "vitest";
import type { ChainKey } from "@diversify/shared";
import { CoinShort, FeeOverCeiling, type PreparedTx, type SignedTx, type SwapQuote } from "../../src/chains/types.ts";
import { blockStateAbi, erc20Abi, swapRouter02Abi } from "../../src/chains/evm/abis.ts";
import { createEvmClient } from "../../src/chains/evm/client.ts";
import { errorText, isExecutionFailure, revertReason, rpcReason } from "../../src/chains/evm/errors.ts";
import { EvmDriver } from "../../src/chains/evm/index.ts";
import { diversifyVaultAbi } from "../../src/chains/evm/vault-abi.ts";
import { fakeChain, MULTICALL3 } from "./fake-chain.ts";
import { HASH_A, HttpFailure, RpcError, rpcFeeHistory, rpcReceipt, startFakeRpc } from "./fake-rpc.ts";
import type { RpcHandler } from "./fake-rpc.ts";
import { onFakeClock, startStallingRpc } from "./slow-rpc.ts";

/**
 * What the EVM driver must do when something goes wrong between the quote and the receipt. The invariants under test:
 *
 * - A transaction the chain would revert (the router's own minOut check included) is never signed: sign() refuses with
 *   the reason, simulate() answers ok:false with it.
 * - A node that fails or stops answering is an outage, never a verdict: simulate/sign/broadcast/getTxStatus pass the RPC
 *   error on (the engine retries) instead of turning it into "would fail", "ok:false", "sent" or "expired".
 * - The nonce is the caller's (a replacement, nonce 0 included) or the node's pending count; the driver keeps none of its
 *   own, so a tx that was signed but never sent leaves no gap and two signed at once share one nonce (at most one lands).
 * - broadcast() reports success only when the node took the tx or the tx itself is on chain; a refusal keeps the node's own words
 *   and the nonce (viem names every JSON-RPC -32000 "Missing or invalid parameters").
 * - "expired" only when the nonce is used at confirmation depth and the tx's own receipt is still missing on a second look.
 * - What a confirmed tx delivered is measured conservatively: only fungible Transfer logs to the owner, native coin the
 *   lower of two readings (the fee added back only for the sender), never below zero.
 * - errors.ts tells reverts (and out-of-funds) from transport failures, through any wrapping, and names the revert.
 */

// Private key 0x...01 is a public test vector, never used for anything real.
const KEY_HEX = `0x${"0".repeat(63)}1`;
const KEY_ADDRESS = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf";
const OTHER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const OPERATOR = "0x00000000000000000000000000000000000000a1";
const VAULT = "0x9999999999999999999999999999999999999999";
const TOKEN = "0x1111111111111111111111111111111111111111";
const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const GWEI = 1_000_000_000n;
const E18 = 10n ** 18n;

const uint = (n: bigint): Hex => pad(toHex(n), { size: 32 });
const topic = (address: string): Hex => pad(address as Hex, { size: 32 });
const errorAbi = [{ type: "error", name: "Error", inputs: [{ type: "string", name: "message" }] }] as const;
const panicAbi = [{ type: "error", name: "Panic", inputs: [{ type: "uint256", name: "code" }] }] as const;
const errorData = (message: string): Hex => encodeErrorResult({ abi: errorAbi, errorName: "Error", args: [message] });

const closers: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((s) => s.close()));
});

async function driverWith(handlers: Record<string, RpcHandler>, chain: ChainKey = "ethereum") {
  const rpc = await startFakeRpc(handlers);
  closers.push(rpc);
  return { driver: new EvmDriver({ chain, rpcUrls: [rpc.url], confirmations: 3 }), rpc };
}

async function stallingDriver(handlers: Record<string, RpcHandler>, stalled: string[]) {
  const node = await startStallingRpc(handlers, stalled);
  closers.push(node);
  return { driver: new EvmDriver({ chain: "ethereum", rpcUrls: [node.url], confirmations: 3 }), node };
}

/** A viem client on the fake node, to get the exact error objects viem raises for an RPC answer. */
async function clientWith(handlers: Record<string, RpcHandler>) {
  const rpc = await startFakeRpc(handlers);
  closers.push(rpc);
  return createEvmClient("ethereum", [rpc.url]);
}

// EIP-1559 market: base fee 1 gwei, tips p10 = 0, p50 = 0.05 gwei, p90 = 1 gwei.
const gasHandlers: Record<string, RpcHandler> = {
  eth_feeHistory: () => rpcFeeHistory(GWEI, [0n, 50_000_000n, GWEI]),
  eth_gasPrice: () => "0x42c1d80",
  eth_estimateGas: () => "0x5208",
};

const transfer = (to: string, value: bigint): PreparedTx => ({ label: "transfer", payload: { to, data: "0x", value: value.toString() } });

/** A transfer signed by the test key with nonce 7, under HASH_A (the hash the fake receipts answer for). */
async function signedWithNonce7(): Promise<SignedTx> {
  const { driver } = await driverWith({ eth_getTransactionCount: () => "0x7", ...gasHandlers });
  return { ...(await driver.sign(transfer(OTHER, 1n), driver.parseSecret(KEY_HEX))), hash: HASH_A };
}

/** Uniswap V3 native → USDC swap quote with a 1 990 USDC floor. */
const swapQuote = (): SwapQuote => ({
  dex: "uniswap-v3",
  assetIn: "native",
  assetOut: USDC,
  amountIn: E18,
  expectedOut: 2_000_000_000n,
  minOut: 1_990_000_000n,
  priceImpactBps: 1,
  route: "WETH → USDC (uniswap-v3 0.05%)",
  liquidityUsd: null,
  gasEstimate: null,
  payload: { v: 1, kind: "v3", path: [WETH, USDC], fees: [500], nativeIn: true, nativeOut: false },
  quotedAt: Date.now(),
});

/**
 * SwapRouter02 in miniature: like the real router, exactInput reverts with "Too little received" when the pool would pay
 * less than the amountOutMinimum written in the calldata, both in eth_call and in eth_estimateGas.
 */
function routerPaying(poolPays: bigint): Record<string, RpcHandler> {
  const run = ([tx]: unknown[]): void => {
    const outer = decodeFunctionData({ abi: swapRouter02Abi, data: (tx as { data: Hex }).data });
    const [, steps] = outer.args as unknown as [bigint, Hex[]];
    const exact = decodeFunctionData({ abi: swapRouter02Abi, data: steps[0] as Hex });
    const { amountOutMinimum } = (exact.args as unknown as [{ amountOutMinimum: bigint }])[0];
    if (poolPays < amountOutMinimum) throw new RpcError("execution reverted: Too little received", 3, errorData("Too little received"));
  };
  return {
    ...gasHandlers,
    eth_getTransactionCount: () => "0x0",
    eth_call: (params) => {
      run(params);
      return "0x";
    },
    eth_estimateGas: (params) => {
      run(params);
      return "0x2dc6c";
    },
  };
}

describe("a swap that would pay less than its floor is never signed", () => {
  it("the router's minOut check reverts the estimate: sign refuses with the reason and simulate says ok:false", async () => {
    const [swap] = (await new EvmDriver({ chain: "ethereum", rpcUrls: ["http://127.0.0.1:1"], confirmations: 3 }).buildSwap(
      swapQuote(),
      KEY_ADDRESS,
      KEY_ADDRESS,
    )) as [PreparedTx];

    const short = await driverWith(routerPaying(1_989_999_999n)); // one unit below the floor
    await expect(short.driver.sign(swap, short.driver.parseSecret(KEY_HEX))).rejects.toThrow(/would fail: Too little received/);
    expect(await short.driver.simulate(swap, KEY_ADDRESS)).toEqual({
      ok: false,
      error: "Too little received",
      fee: null,
      amountOut: null,
      failure: expect.objectContaining({ kind: "slippage" }),
    });

    const enough = await driverWith(routerPaying(1_990_000_000n)); // exactly the floor
    const signed = await enough.driver.sign(swap, enough.driver.parseSecret(KEY_HEX));
    expect(parseTransaction(signed.raw as Hex).gas).toBe(225_000n); // 187 500 estimated, plus 20%
    expect((await enough.driver.simulate(swap, KEY_ADDRESS)).ok).toBe(true);
  });

  it("an RPC failure while estimating gas is passed on as itself, not as 'would fail'", async () => {
    const { driver } = await driverWith({
      ...gasHandlers,
      eth_getTransactionCount: () => "0x0",
      eth_estimateGas: () => {
        throw new RpcError("header not found");
      },
    });
    const err = await driver.sign(transfer(OTHER, 1n), driver.parseSecret(KEY_HEX)).catch((e: unknown) => e);
    expect(errorText(err)).toContain("header not found");
    expect(errorText(err)).not.toContain("would fail");
  });
});

describe("a fee ceiling (bridge transactions)", () => {
  const market: Record<string, RpcHandler> = { ...gasHandlers, eth_getTransactionCount: () => "0x0" };

  it("signs with the room an ordinary transaction has, or not at all: one overtaken by the base fee would hold the wallet", async () => {
    const { driver } = await driverWith(market);
    const key = driver.parseSecret(KEY_HEX);
    const free = await driver.sign(transfer(OTHER, 1n), key);
    const { gas, maxFeePerGas } = parseTransaction(free.raw as Hex);
    const most = gas! * maxFeePerGas!;
    expect((await driver.sign(transfer(OTHER, 1n), key, { maxFee: most })).raw).toBe(free.raw);
    for (const maxFee of [most - 1n, 0n]) await expect(driver.sign(transfer(OTHER, 1n), key, { maxFee })).rejects.toThrow(FeeOverCeiling);
  });

  it("a last check runs after every read and stops the key; a fresh estimate reads the market again", async () => {
    const { driver, rpc } = await driverWith(market);
    let reads = 0;
    const refuse = () => {
      reads = rpc.calls.length;
      throw new Error("switched off");
    };
    await expect(driver.sign(transfer(OTHER, 1n), driver.parseSecret(KEY_HEX), { beforeSign: refuse })).rejects.toThrow("switched off");
    expect(rpc.calls.map((c) => c.method)).toEqual(expect.arrayContaining(["eth_getTransactionCount", "eth_estimateGas", "eth_feeHistory"]));
    expect(rpc.calls).toHaveLength(reads);
    const markets = () => rpc.calls.filter((c) => c.method === "eth_feeHistory").length;
    const before = markets();
    await driver.estimateDeliveryFee(USDC, "standard");
    expect(markets()).toBe(before);
    await driver.estimateDeliveryFee(USDC, "standard", { fresh: true });
    expect(markets()).toBe(before + 1);
    const one = await driver.estimateApprovalFee("standard");
    expect(markets()).toBe(before + 1);
    // Of as many approvals as the caller knows are sent; one through every router but the Uniswap API's.
    expect(await driver.estimateApprovalFee("standard", 3)).toBe(3n * one);
    expect([driver.approvalsThrough("uniswap-v3"), driver.approvalsThrough("kyberswap"), driver.approvalsThrough("uniswap-api")]).toEqual([1, 1, 2]);
    expect(markets()).toBe(before + 1);
  });
});

describe("a transaction behind others of the same wallet", () => {
  const pays = (coin: bigint, heights: bigint[] = [100n]) => {
    const { handlers } = fakeChain({
      [MULTICALL3]: {
        abi: blockStateAbi as Abi,
        fns: { getBlockNumber: () => (heights.length > 1 ? heights.shift()! : heights[0]!), getEthBalance: () => coin },
      },
    });
    return driverWith({ ...gasHandlers, ...handlers, eth_getTransactionCount: () => "0x0" });
  };

  it("is signed only when the coin covers its value and its whole gas limit at the ceiling beside the most the others may take", async () => {
    const { driver } = await pays(E18);
    const key = driver.parseSecret(KEY_HEX);
    const cost = driver.maxCost(await driver.sign(transfer(OTHER, 5n), key));
    const { gas, maxFeePerGas } = parseTransaction((await driver.sign(transfer(OTHER, 5n), key)).raw as Hex);
    expect(cost).toBe(5n + gas! * maxFeePerGas!);
    const beside = (others: bigint) => driver.sign(transfer(OTHER, 5n), key, { waiting: { cost: others } });
    expect(driver.maxCost(await beside(E18 - cost))).toBe(cost);
    await expect(beside(E18 - cost + 1n)).rejects.toMatchObject({ held: E18, fee: cost - 5n, constructor: CoinShort });
  });

  it("a node behind the wallet's last landed transaction is asked again, and its balance never decides", async () => {
    const { driver } = await pays(E18, [98n, 99n, 100n]);
    const key = driver.parseSecret(KEY_HEX);
    await expect(driver.sign(transfer(OTHER, 1n), key, { waiting: { cost: 0n, atHeight: 100n } })).resolves.toMatchObject({ validity: { nonce: 0 } });
    const stuck = await pays(E18, [99n]);
    await expect(stuck.driver.sign(transfer(OTHER, 1n), key, { waiting: { cost: 0n, atHeight: 100n } })).rejects.toThrow("has not seen");
  });
});

describe("what a send reads of its tokens", () => {
  /** Enough for two requests: viem puts about 28 balance reads into one. */
  const tokens = Array.from({ length: 40 }, (_, i) => `0x${(0xb000 + i).toString(16).padStart(40, "0")}`);
  const node = (broken: string | null, answers: () => unknown) => {
    const { handlers } = fakeChain(
      Object.fromEntries(
        tokens.map((t) => [
          t,
          {
            abi: erc20Abi as Abi,
            fns: {
              balanceOf: () => {
                if (t === broken) throw new RpcError("execution reverted", 3);
                return 5n;
              },
            },
          },
        ]),
      ),
    );
    const last = tokens.at(-1)!.slice(2);
    return driverWith({
      ...gasHandlers,
      eth_getBalance: () => toHex(E18),
      eth_call: (params) =>
        String((params[0] as { data: string }).data).includes(last) ? (answers() ?? handlers.eth_call!(params)) : handlers.eth_call!(params),
    });
  };
  const facts = (driver: EvmDriver, assets: string[]) => driver.transferFacts(KEY_ADDRESS, OTHER, assets, "standard");

  it("a request for some of the balances that fails is a node that did not answer, not tokens that can't be sent", async () => {
    const { driver } = await node(null, () => {
      throw new HttpFailure({ status: 503, body: "overloaded" });
    });
    await expect(facts(driver, tokens)).rejects.toThrow(/503|HTTP/);
  });

  it("a token whose own contract refuses to tell its balance is named by itself, alone or among others", async () => {
    const { driver } = await node(tokens[1]!, () => undefined);
    const all = await facts(driver, tokens);
    expect(all.flatMap((f) => (f.blocked ? [f.asset] : []))).toEqual([tokens[1]]);
    expect((await facts(driver, [tokens[1]!]))[0]!.blocked).toMatchObject({ code: "not_transferable" });
  });
});

describe("nonces", () => {
  it("sign takes the node's pending count, so it never reuses the nonce of a tx already waiting in the mempool", async () => {
    // One tx of ours is pending: the latest block says 5, the pending view 6.
    const { driver } = await driverWith({ ...gasHandlers, eth_getTransactionCount: ([, tag]) => (tag === "pending" ? "0x6" : "0x5") });
    const signed = await driver.sign(transfer(OTHER, 1n), driver.parseSecret(KEY_HEX));
    expect(parseTransaction(signed.raw as Hex).nonce).toBe(6);
    expect(signed.validity).toEqual({ nonce: 6 });
  });

  it("keeps no nonce of its own: an unsent tx leaves no gap, two signed at once share one nonce, a sent one moves it on", async () => {
    let pending = 6;
    const { driver } = await driverWith({ ...gasHandlers, eth_getTransactionCount: () => toHex(pending) });
    const key = driver.parseSecret(KEY_HEX);
    const nonceOf = async (tx: Promise<SignedTx>) => parseTransaction((await tx).raw as Hex).nonce;

    expect(await nonceOf(driver.sign(transfer(OTHER, 1n), key))).toBe(6); // signed, never broadcast (a crash, a refusal)
    expect(await nonceOf(driver.sign(transfer(OTHER, 2n), key))).toBe(6); // so the next one takes the same nonce: no gap
    const together = await Promise.all([driver.sign(transfer(OTHER, 3n), key), driver.sign(transfer(OTHER, 4n), key)]);
    expect(together.map((s) => parseTransaction(s.raw as Hex).nonce)).toEqual([6, 6]); // at most one of them can be mined
    expect(together[0]?.hash).not.toBe(together[1]?.hash);

    pending = 7; // the node took one of them
    expect(await nonceOf(driver.sign(transfer(OTHER, 5n), key))).toBe(7);
  });

  it("an explicit nonce of 0 is used as given (the replacement of a wallet's very first tx)", async () => {
    const { driver, rpc } = await driverWith({ ...gasHandlers, eth_getTransactionCount: () => "0x9" });
    const signed = await driver.sign(transfer(OTHER, 1n), driver.parseSecret(KEY_HEX), { nonce: 0 });
    expect(parseTransaction(signed.raw as Hex).nonce).toBe(0);
    expect(signed.validity).toEqual({ nonce: 0 });
    expect(rpc.calls.some((c) => c.method === "eth_getTransactionCount")).toBe(false);
  });
});

describe("simulate", () => {
  const reverting =
    (data: Hex | undefined): RpcHandler =>
    () => {
      throw new RpcError("execution reverted", 3, data);
    };

  it.each([
    ["Error(string) from the router", errorData("Too little received"), "Too little received"],
    ["a Panic (arithmetic overflow)", encodeErrorResult({ abi: panicAbi, errorName: "Panic", args: [0x11n] }), "Panic(17)"],
    [
      "a vault custom error, with its arguments",
      encodeErrorResult({ abi: diversifyVaultAbi, errorName: "InsufficientOutput", args: [900n, 990n] }),
      "InsufficientOutput(900, 990)",
    ],
    ["a selector no known ABI has", "0xdeadbeef" as Hex, "reverted with custom error 0xdeadbeef"],
  ])("a revert with %s is ok:false, named", async (_name, data, reason) => {
    const { driver } = await driverWith({ ...gasHandlers, eth_call: reverting(data) });
    expect(await driver.simulate(transfer(OTHER, 1n), KEY_ADDRESS)).toEqual({ ok: false, error: reason, fee: null, amountOut: null });
  });

  it("a revert without data is still ok:false, with a one-line reason", async () => {
    const { driver } = await driverWith({ ...gasHandlers, eth_call: reverting(undefined) });
    const result = await driver.simulate(transfer(OTHER, 1n), KEY_ADDRESS);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/revert/i);
    expect(result.error).not.toContain("\n");
  });

  it("a call that passes but whose gas estimate reverts is ok:false too", async () => {
    const { driver } = await driverWith({ ...gasHandlers, eth_call: () => "0x", eth_estimateGas: reverting(errorData("STF")) });
    expect(await driver.simulate(transfer(OTHER, 1n), KEY_ADDRESS)).toMatchObject({ ok: false, error: "STF" });
  });

  it("not enough coin for the value and gas is ok:false (the wallet can be funded), not an outage", async () => {
    const { driver } = await driverWith({
      ...gasHandlers,
      eth_call: () => {
        throw new RpcError("insufficient funds for gas * price + value: balance 0, tx cost 1000000000000000000");
      },
    });
    const result = await driver.simulate(transfer(OTHER, E18), KEY_ADDRESS);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/exceeds the balance/);
  });

  it("an RPC failure is thrown (retry later), never reported as a failed simulation (refuse the trade)", async () => {
    const { driver } = await driverWith({
      ...gasHandlers,
      eth_call: () => {
        throw new RpcError("header not found");
      },
    });
    await expect(driver.simulate(transfer(OTHER, 1n), KEY_ADDRESS)).rejects.toThrow(/header not found/);
  });

  it("vault mode simulates as the operator that will send the tx, not as the vault that holds the funds", async () => {
    const notOperator = encodeErrorResult({ abi: diversifyVaultAbi, errorName: "NotOperator" });
    const asOperatorOnly: RpcHandler = ([tx]) => {
      if ((tx as { from?: string }).from?.toLowerCase() !== OPERATOR) throw new RpcError("execution reverted", 3, notOperator);
      return "0x5208";
    };
    const { driver } = await driverWith({ ...gasHandlers, eth_call: asOperatorOnly, eth_estimateGas: asOperatorOnly });
    expect(await driver.simulate({ ...transfer(OTHER, 0n), from: OPERATOR }, VAULT)).toMatchObject({ ok: true, error: null });
    expect(await driver.simulate(transfer(OTHER, 0n), VAULT)).toMatchObject({ ok: false, error: "NotOperator()" });
  });
});

describe("broadcast", () => {
  const signed: SignedTx = { hash: HASH_A, raw: "0x02aa", validity: { nonce: 5 } };

  it("'nonce too low' is not success when the receipt that would prove our tx landed can't be read", async () => {
    const { driver } = await driverWith({
      eth_sendRawTransaction: () => {
        throw new RpcError("nonce too low");
      },
      eth_getTransactionReceipt: () => {
        throw new RpcError("header not found");
      },
    });
    await expect(driver.broadcast(signed)).rejects.toThrow(/header not found/);
  });

  it.each([["nonce too low: next nonce 6, tx nonce 5"], ["replacement transaction underpriced"], ["insufficient funds for gas * price + value: balance 0"]])(
    "a refusal (JSON-RPC -32000 %j) keeps the node's words and the nonce, not only viem's 'Missing or invalid parameters'",
    async (said) => {
      const { driver } = await driverWith({
        eth_sendRawTransaction: () => {
          throw new RpcError(said);
        },
        eth_getTransactionReceipt: () => null,
      });
      const err = (await driver.broadcast(signed).catch((e: unknown) => e)) as Error;
      expect(err.message).toBe(`Sending the transaction with nonce 5 failed: ${said} (Missing or invalid parameters)`);
    },
  );
});

describe("transaction status", () => {
  const HEAD = { eth_blockNumber: () => "0x64" }; // 100; settled = 3 blocks behind = 97

  it("an RPC failure reading the receipt is an error, never 'expired'", async () => {
    const signed = await signedWithNonce7();
    const { driver } = await driverWith({
      ...HEAD,
      eth_getTransactionReceipt: () => {
        throw new RpcError("header not found");
      },
      eth_getTransactionCount: () => "0x8", // the nonce is used: a swallowed receipt error would read as "replaced"
    });
    await expect(driver.getTxStatus(signed)).rejects.toThrow(/header not found/);
  });

  it("a failing second look at the receipt (after the nonce moved on) is an error, never 'expired'", async () => {
    const signed = await signedWithNonce7();
    let reads = 0;
    const { driver } = await driverWith({
      ...HEAD,
      eth_getTransactionReceipt: () => {
        if (++reads === 1) return null;
        throw new RpcError("header not found");
      },
      eth_getTransactionCount: () => "0x8",
    });
    await expect(driver.getTxStatus(signed)).rejects.toThrow(/header not found/);
  });

  it("without a stored nonce, the nonce is read from the raw tx itself", async () => {
    const signed = { ...(await signedWithNonce7()), validity: {} };
    const used = await driverWith({ ...HEAD, eth_getTransactionReceipt: () => null, eth_getTransactionCount: () => "0x8" });
    expect(await used.driver.getTxStatus(signed)).toEqual({ state: "expired" });
    const free = await driverWith({ ...HEAD, eth_getTransactionReceipt: () => null, eth_getTransactionCount: () => "0x7" });
    expect(await free.driver.getTxStatus(signed)).toEqual({ state: "pending" });
  });

  it("on a chain younger than the confirmation depth the nonce is read at block 0", async () => {
    const signed = await signedWithNonce7();
    const { driver, rpc } = await driverWith({ eth_blockNumber: () => "0x2", eth_getTransactionReceipt: () => null, eth_getTransactionCount: () => "0x0" });
    expect(await driver.getTxStatus(signed)).toEqual({ state: "pending" });
    expect(rpc.calls.filter((c) => c.method === "eth_getTransactionCount").map((c) => c.params[1])).toEqual(["0x0"]);
  });

  describe("a failed tx is reported failed even when its reason can't be found", () => {
    const rpcTx = (to: string | null) => ({
      hash: HASH_A,
      nonce: "0x7",
      blockHash: `0x${"b".repeat(64)}`,
      blockNumber: "0x64",
      transactionIndex: "0x0",
      from: KEY_ADDRESS,
      to,
      value: "0x0",
      gas: "0x5208",
      gasPrice: "0x3b9aca00",
      input: "0x6001",
      type: "0x0",
      v: "0x25",
      r: `0x${"1".repeat(64)}`,
      s: `0x${"2".repeat(64)}`,
    });
    const fee = 21_000n * GWEI;
    const failedReceipt = { eth_getTransactionReceipt: () => rpcReceipt({ status: "0x0" }) };

    it("the replay no longer reverts (the state moved on)", async () => {
      const signed = await signedWithNonce7();
      const { driver } = await driverWith({ ...failedReceipt, eth_getTransactionByHash: () => rpcTx(OTHER), eth_call: () => "0x" });
      expect(await driver.getTxStatus(signed)).toEqual({ state: "failed", fee, error: "transaction reverted", height: 100n });
    });

    it("the node can't return the tx to replay", async () => {
      const signed = await signedWithNonce7();
      const { driver } = await driverWith({
        ...failedReceipt,
        eth_getTransactionByHash: () => {
          throw new RpcError("header not found");
        },
      });
      expect(await driver.getTxStatus(signed)).toEqual({ state: "failed", fee, error: "transaction reverted", height: 100n });
    });

    it("a failed contract creation is replayed without a recipient", async () => {
      const signed = await signedWithNonce7();
      const { driver, rpc } = await driverWith({
        ...failedReceipt,
        eth_getTransactionByHash: () => rpcTx(null),
        eth_call: () => {
          throw new RpcError("execution reverted", 3, errorData("constructor failed"));
        },
      });
      expect(await driver.getTxStatus(signed)).toEqual({ state: "failed", fee, error: "constructor failed", height: 100n });
      const replay = rpc.calls.find((c) => c.method === "eth_call")?.params[0] as { to?: string; data?: string };
      expect(replay.to).toBeUndefined();
      expect(replay.data).toBe("0x6001");
    });
  });

  describe("what a confirmed tx delivered", () => {
    const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
    const WITHDRAWAL = "0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65";
    const fee = 21_000n * GWEI;
    const rpcLog = (address: string, topics: Hex[], data: Hex) => ({
      address,
      topics,
      data,
      blockNumber: "0x64",
      transactionHash: HASH_A,
      transactionIndex: "0x0",
      blockHash: `0x${"b".repeat(64)}`,
      logIndex: "0x0",
      removed: false,
    });
    const unwrap = (wad: bigint) => rpcLog(WETH, [WITHDRAWAL, topic(OTHER)], uint(wad));
    const balances =
      (before: bigint, after: bigint): RpcHandler =>
      ([, block]) =>
        toHex(block === "0x64" ? after : before);

    it("an NFT Transfer of the same contract (token id indexed, no amount) is not counted as tokens received", async () => {
      const signed = await signedWithNonce7();
      const { driver } = await driverWith({
        eth_getTransactionReceipt: () =>
          rpcReceipt({
            logs: [
              rpcLog(TOKEN, [TRANSFER, topic(OTHER), topic(KEY_ADDRESS)], uint(500n)),
              rpcLog(TOKEN, [TRANSFER, topic(OTHER), topic(KEY_ADDRESS), uint(77n)], "0x"), // ERC-721 token id 77
            ],
          }),
      });
      expect(await driver.getTxStatus(signed, { owner: KEY_ADDRESS, asset: TOKEN })).toMatchObject({ state: "confirmed", amountOut: 500n });
    });

    it("coin paid to a recipient that did not send the tx: its balance change counts as is, no fee added back", async () => {
      // The wallet sent the swap and paid the fee; the recipient's balance moved by 600 although the unwrap says 1000.
      const signed = await signedWithNonce7();
      const { driver } = await driverWith({
        eth_getTransactionReceipt: () => rpcReceipt({ from: KEY_ADDRESS, logs: [unwrap(1000n)] }),
        eth_getBalance: balances(E18, E18 + 600n),
      });
      expect(await driver.getTxStatus(signed, { owner: OTHER, asset: "native" })).toMatchObject({ state: "confirmed", amountOut: 600n });
    });

    it("a balance that went down is 0 received, never a negative amount", async () => {
      const signed = await signedWithNonce7();
      const { driver } = await driverWith({
        eth_getTransactionReceipt: () => rpcReceipt({ from: KEY_ADDRESS, logs: [] }),
        eth_getBalance: balances(E18, E18 - fee - 5000n),
      });
      expect(await driver.getTxStatus(signed, { owner: KEY_ADDRESS, asset: "native" })).toMatchObject({ state: "confirmed", amountOut: 0n });
    });
  });
});

describe("a node that stops answering is an outage, never a verdict", () => {
  it("simulate throws the timeout instead of calling the trade failed", async () => {
    const { driver, node } = await stallingDriver(gasHandlers, ["eth_call"]);
    await expect(onFakeClock(() => driver.simulate(transfer(OTHER, 1n), KEY_ADDRESS))).rejects.toThrow(/took too long/);
    expect(node.held).toEqual(["eth_call", "eth_call"]); // tried once more, then gave up
  });

  it("sign throws the timeout of the gas estimate, not 'would fail', and signs nothing", async () => {
    const { driver } = await stallingDriver({ ...gasHandlers, eth_getTransactionCount: () => "0x0" }, ["eth_estimateGas"]);
    const err = await onFakeClock(() => driver.sign(transfer(OTHER, 1n), driver.parseSecret(KEY_HEX))).catch((e: unknown) => e);
    expect(errorText(err)).toContain("took too long");
    expect(errorText(err)).not.toContain("would fail");
  });

  it("broadcast throws the timeout: the tx is not taken as sent", async () => {
    const { driver } = await stallingDriver({}, ["eth_sendRawTransaction"]);
    await expect(onFakeClock(() => driver.broadcast({ hash: HASH_A, raw: "0x02aa", validity: { nonce: 5 } }))).rejects.toThrow(/took too long/);
  });

  it("getTxStatus throws when the settled nonce can't be read: the tx is not given up on", async () => {
    const signed = await signedWithNonce7();
    const { driver } = await stallingDriver({ eth_blockNumber: () => "0x64", eth_getTransactionReceipt: () => null }, ["eth_getTransactionCount"]);
    await expect(onFakeClock(() => driver.getTxStatus(signed))).rejects.toThrow(/took too long/);
  });

  it("getTxStatus throws when the receipt can't be read, even with the nonce long used", async () => {
    const signed = await signedWithNonce7();
    const { driver } = await stallingDriver({ eth_blockNumber: () => "0x64", eth_getTransactionCount: () => "0x8" }, ["eth_getTransactionReceipt"]);
    await expect(onFakeClock(() => driver.getTxStatus(signed))).rejects.toThrow(/took too long/);
  });

  it("quote throws the timeout, not 'no route': an outage must not read as a market without liquidity", async () => {
    const { driver } = await stallingDriver({}, ["eth_call"]);
    const err = await onFakeClock(() => driver.quote({ assetIn: "native", assetOut: TOKEN, amountIn: E18, slippageBps: 50, wallet: KEY_ADDRESS })).catch(
      (e: unknown) => e,
    );
    expect((err as Error).name).not.toBe("NoRouteError");
    expect(errorText(err)).toContain("took too long");
  });
});

describe("error classification (errors.ts)", () => {
  it.each([
    ["execution reverted", 3, errorData("STF"), true],
    ["insufficient funds for gas * price + value", -32000, undefined, true],
    ["gas required exceeds allowance (30000000)", -32000, undefined, true],
    ["out of gas", -32000, undefined, true],
    ["invalid opcode: INVALID", -32000, undefined, true],
    ["header not found", -32000, undefined, false],
    ["nonce too low", -32000, undefined, false],
    ["replacement transaction underpriced", -32000, undefined, false],
    ["already known", -32000, undefined, false],
    ["method not found", -32601, undefined, false],
  ] as const)("eth_call answered %j (code %i): execution failure = %s", async (message, code, data, expected) => {
    const client = await clientWith({
      eth_call: () => {
        throw new RpcError(message, code, data);
      },
    });
    const err = await client.call({ account: KEY_ADDRESS, to: OTHER, data: "0x" }).catch((e: unknown) => e);
    expect(isExecutionFailure(err)).toBe(expected);
  });

  it("a timeout is not an execution failure", async () => {
    const node = await startStallingRpc({}, ["eth_call"]);
    closers.push(node);
    const client = createEvmClient("ethereum", [node.url]);
    const err = await onFakeClock(() => client.call({ to: OTHER, data: "0x" })).catch((e: unknown) => e);
    expect(errorText(err)).toContain("took too long");
    expect(isExecutionFailure(err)).toBe(false);
  });

  describe("revertReason of a contract read", () => {
    const readReverting = async (data: Hex | undefined, abi: Abi, functionName: string) => {
      const client = await clientWith({
        eth_call: () => {
          throw new RpcError("execution reverted", 3, data);
        },
      });
      return client.readContract({ address: VAULT, abi, functionName }).catch((e: unknown) => e);
    };

    it("Error(string) gives its message, a Panic viem's explanation, no data the node's message", async () => {
      expect(revertReason(await readReverting(errorData("paused"), erc20Abi, "decimals"))).toBe("paused");
      expect(revertReason(await readReverting(encodeErrorResult({ abi: panicAbi, errorName: "Panic", args: [0x11n] }), erc20Abi, "decimals"))).toMatch(
        /overflow/,
      );
      expect(revertReason(await readReverting(undefined, erc20Abi, "decimals"))).toBe("execution reverted");
    });

    it("a contract's own words are one line of at most 300 characters, without control or invisible ones", async () => {
      const words = `Send\u0000 to\r\n\u001b[31mme\u202e now ${"x".repeat(400)}`;
      const shown = "Send to [31mme now ";
      expect(revertReason(await readReverting(errorData(words), erc20Abi, "decimals"))).toBe(shown + "x".repeat(300 - shown.length));
      // As the node repeats them in its own message.
      const said = new BaseError("refused", { details: `execution reverted: a\u0007b\u2028c ${"y".repeat(400)}` });
      expect(rpcReason(said)).toBe(`execution reverted: a b c ${"y".repeat(400)} (refused)`.slice(0, 300));
    });

    it("a custom error of the vault reads with its name and arguments, whether or not the read's ABI declares it", async () => {
      const exceeds = encodeErrorResult({ abi: diversifyVaultAbi, errorName: "ExceedsMaxPerTrade", args: [10n, 5n] });
      expect(revertReason(await readReverting(exceeds, diversifyVaultAbi as Abi, "operator"))).toBe("ExceedsMaxPerTrade(10, 5)");
      expect(revertReason(await readReverting(exceeds, erc20Abi, "decimals"))).toBe("ExceedsMaxPerTrade(10, 5)");
      const notOperator = encodeErrorResult({ abi: diversifyVaultAbi, errorName: "NotOperator" });
      expect(revertReason(await readReverting(notOperator, diversifyVaultAbi as Abi, "operator"))).toBe("NotOperator()");
    });

    it("a custom error only the read's own ABI declares is named from that ABI", async () => {
      const abi = [
        { type: "function", name: "quote", inputs: [], outputs: [{ type: "uint256" }], stateMutability: "view" },
        { type: "error", name: "TooLittleReceived", inputs: [{ type: "uint256", name: "got" }] },
      ] as const;
      const data = encodeErrorResult({ abi, errorName: "TooLittleReceived", args: [5n] });
      expect(revertReason(await readReverting(data, abi as Abi, "quote"))).toBe("TooLittleReceived(5)");
    });
  });

  it("errorText reads through plain Errors that wrap viem errors, so a wrapped revert is still a revert", async () => {
    const client = await clientWith({
      eth_call: () => {
        throw new RpcError("execution reverted: STF", 3);
      },
    });
    const inner = await client.call({ to: OTHER, data: "0x" }).catch((e: unknown) => e);
    const wrapped = new Error("Swap step failed", { cause: inner });
    expect(errorText(wrapped)).toMatch(/^swap step failed \| .*stf/);
    expect(isExecutionFailure(wrapped)).toBe(true);
    expect(isExecutionFailure(new Error("Swap step failed", { cause: new Error("execution reverted: STF") }))).toBe(true);
    expect(isExecutionFailure(new Error("Swap step failed", { cause: new Error("ECONNRESET") }))).toBe(false);
  });

  it("errorText and isExecutionFailure stop on a cause chain that loops back on itself", () => {
    const a = new Error("A") as Error & { cause?: unknown };
    const b = new Error("B", { cause: a });
    a.cause = b;
    const text = errorText(a);
    expect(text.startsWith("a | b | a")).toBe(true);
    expect(text.split(" | ").length).toBeLessThanOrEqual(10);
    expect(isExecutionFailure(a)).toBe(false);
  });

  it("values that are not errors still produce text, and a reason is one line of at most 300 characters", () => {
    expect(errorText("Nonce Too Low")).toBe("nonce too low");
    expect(isExecutionFailure("execution reverted")).toBe(true);
    expect(revertReason("boom")).toBe("boom");
    expect(revertReason(new Error(`${"x".repeat(400)}\nsecond line`))).toBe("x".repeat(300));
  });
});
