import { decodeFunctionData, encodeErrorResult, getAddress, keccak256, pad, parseTransaction, recoverTransactionAddress, toHex } from "viem";
import type { Hex, TransactionSerialized } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChainKey } from "@diversify/shared";
import type { PreparedTx, SignedTx, SwapQuote } from "../../src/chains/types.ts";
import { erc20Abi, swapRouter02Abi, swapRouterAbi, v2RouterAbi } from "../../src/chains/evm/abis.ts";
import { EVM_CHAIN_CONFIG } from "../../src/chains/evm/dexes.ts";
import { EvmDriver } from "../../src/chains/evm/index.ts";
import { parseTxPayload } from "../../src/chains/evm/swap.ts";
import { HASH_A, RpcError, rpcFeeHistory, rpcReceipt, startFakeRpc } from "./fake-rpc.ts";
import type { FakeRpc, RpcHandler } from "./fake-rpc.ts";

// Private key 0x...01 is a public test vector, never used for anything real.
const KEY_HEX = `0x${"0".repeat(63)}1`;
const KEY_ADDRESS = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf";
const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const OTHER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const UNREACHABLE = "http://127.0.0.1:1";

const servers: FakeRpc[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function driverWith(chain: ChainKey, handlers: Record<string, RpcHandler>, confirmations = 3) {
  const rpc = await startFakeRpc(handlers);
  servers.push(rpc);
  return { driver: new EvmDriver({ chain, rpcUrls: [rpc.url], confirmations }), rpc };
}

const offlineDriver = (chain: ChainKey = "ethereum") => new EvmDriver({ chain, rpcUrls: [UNREACHABLE], confirmations: 3 });

const uint = (n: bigint): Hex => pad(toHex(n), { size: 32 });

const GWEI = 1_000_000_000n;
// EIP-1559 market: next base fee 1 gwei; per-block tip percentiles p10 = 0, p50 = 0.05 gwei, p90 = 1 gwei.
// => tips: economy 0.01 gwei (floor), standard 0.05 gwei, fast 1.25 gwei.
// BSC-style market: eth_gasPrice 0.07 gwei.
const gasHandlers = {
  eth_feeHistory: () => rpcFeeHistory(GWEI, [0n, 50_000_000n, GWEI]),
  eth_gasPrice: () => "0x42c1d80", // 70_000_000 = 0.07 gwei
  eth_estimateGas: () => "0x5208", // 21000
};

const transferTx = (to: string, value: bigint): PreparedTx => ({
  label: "transfer",
  payload: { to, data: "0x", value: value.toString() },
});

describe("keys and addresses", () => {
  const driver = offlineDriver();

  it("generateKey and addressFromSecret agree, addresses are lowercase", () => {
    const { address, secret } = driver.generateKey();
    expect(secret).toBeInstanceOf(Uint8Array);
    expect(secret).toHaveLength(32);
    expect(address).toMatch(/^0x[0-9a-f]{40}$/);
    expect(driver.addressFromSecret(secret)).toBe(address);
    expect(driver.generateKey().address).not.toBe(address);
  });

  it("parseSecret accepts 32-byte hex with or without 0x and surrounding whitespace", () => {
    const a = driver.parseSecret(KEY_HEX);
    expect(driver.parseSecret(KEY_HEX.slice(2))).toEqual(a);
    expect(driver.parseSecret(`  ${KEY_HEX}\n`)).toEqual(a);
    expect(driver.addressFromSecret(a)).toBe(KEY_ADDRESS);
  });

  it("parseSecret rejects malformed keys without echoing them", () => {
    const bad = ["", "0x1234", "g".repeat(64), `0x${"1".repeat(65)}`, "0x" + "0".repeat(64), `0x${"f".repeat(64)}`];
    for (const input of bad) {
      let message = "";
      try {
        driver.parseSecret(input);
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message, `input ${input.slice(0, 10)}`).not.toBe("");
      if (input.length > 8) expect(message).not.toContain(input.replace(/^0x/, ""));
    }
  });

  it("addressFromSecret refuses a secret that is not 32 bytes", () => {
    expect(() => driver.addressFromSecret(new Uint8Array(31))).toThrow(/32 bytes/);
  });

  it("isValidAddress accepts lowercase and checksummed, rejects typos and junk", () => {
    expect(driver.isValidAddress(USDC)).toBe(true);
    expect(driver.isValidAddress("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48")).toBe(true);
    expect(driver.isValidAddress("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB49")).toBe(false);
    expect(driver.isValidAddress("0x123")).toBe(false);
    expect(driver.isValidAddress("native")).toBe(false);
    expect(driver.isValidAddress("")).toBe(false);
  });
});

describe("construction", () => {
  it("rejects non-EVM chains, missing RPCs and bad numbers", () => {
    expect(() => new EvmDriver({ chain: "solana", rpcUrls: [UNREACHABLE], confirmations: 1 })).toThrow(/does not support/);
    expect(() => new EvmDriver({ chain: "ethereum", rpcUrls: [], confirmations: 1 })).toThrow(/RPC/);
    expect(() => new EvmDriver({ chain: "ethereum", rpcUrls: [UNREACHABLE], confirmations: -1 })).toThrow(/confirmations/);
    expect(() => new EvmDriver({ chain: "ethereum", rpcUrls: [UNREACHABLE], confirmations: 1, maxLogBlocks: 0 })).toThrow();
  });

  it("exposes chain and kind", () => {
    const d = offlineDriver("bsc");
    expect(d.chain).toBe("bsc");
    expect(d.kind).toBe("evm");
  });
});

describe("heights and balances", () => {
  it("safe height is head minus confirmations, floored at zero", async () => {
    const handlers = { eth_blockNumber: () => "0x64" };
    const { driver } = await driverWith("ethereum", handlers, 3);
    expect(await driver.getHead()).toBe(100n);
    expect(await driver.getSafeHeight()).toBe(97n);
    const { driver: shallow } = await driverWith("ethereum", handlers, 500);
    expect(await shallow.getSafeHeight()).toBe(0n);
  });

  it("reads native and ERC-20 balances", async () => {
    const { driver } = await driverWith("ethereum", {
      eth_getBalance: () => "0xde0b6b3a7640000",
      eth_call: () => uint(1234n),
    });
    expect(await driver.getBalance(KEY_ADDRESS, "native")).toBe(10n ** 18n);
    expect(await driver.getBalance(KEY_ADDRESS, USDC)).toBe(1234n);
  });
});

describe("sign", () => {
  it("builds an EIP-1559 tx: pending nonce, 1.2x gas, standard fees by default, chain id, hash = keccak(raw)", async () => {
    const { driver, rpc } = await driverWith("ethereum", { eth_getTransactionCount: () => "0x7", ...gasHandlers });
    const signed = await driver.sign(transferTx(OTHER, 123n), driver.parseSecret(KEY_HEX));

    const parsed = parseTransaction(signed.raw as Hex);
    expect(parsed).toMatchObject({
      type: "eip1559",
      chainId: 1,
      nonce: 7,
      gas: 25_200n, // 21000 * 1.2
      to: OTHER,
      value: 123n,
      maxFeePerGas: 2_050_000_000n, // 2 * 1 gwei base fee + 0.05 gwei tip
      maxPriorityFeePerGas: 50_000_000n,
    });
    expect(await recoverTransactionAddress({ serializedTransaction: signed.raw as TransactionSerialized })).toBe("0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf");
    expect(signed.hash).toBe(keccak256(signed.raw as Hex));
    expect(signed.validity).toEqual({ nonce: 7 });
    const nonceCall = rpc.calls.find((c) => c.method === "eth_getTransactionCount");
    expect(nonceCall?.params[1]).toBe("pending");
  });

  it("Ethereum fee levels: economy pays the floor tip, standard p50, fast p90 * 1.25", async () => {
    const { driver } = await driverWith("ethereum", { eth_getTransactionCount: () => "0x0", ...gasHandlers });
    const key = driver.parseSecret(KEY_HEX);
    const feesOf = async (feeLevel?: "economy" | "standard" | "fast") => {
      const parsed = parseTransaction((await driver.sign(transferTx(OTHER, 1n), key, feeLevel ? { feeLevel } : undefined)).raw as Hex);
      return { maxFee: parsed.maxFeePerGas, tip: parsed.maxPriorityFeePerGas };
    };
    expect(await feesOf("economy")).toEqual({ maxFee: 2_010_000_000n, tip: 10_000_000n });
    expect(await feesOf("standard")).toEqual({ maxFee: 2_050_000_000n, tip: 50_000_000n });
    expect(await feesOf("fast")).toEqual({ maxFee: 3_250_000_000n, tip: 1_250_000_000n });
    expect(await feesOf()).toEqual(await feesOf("standard"));
  });

  it("signs with exactly the nonce it is told to (a replacement reuses the nonce of the tx it replaces)", async () => {
    const { driver, rpc } = await driverWith("ethereum", { eth_getTransactionCount: () => "0x9", ...gasHandlers });
    const signed = await driver.sign(transferTx(OTHER, 1n), driver.parseSecret(KEY_HEX), { nonce: 4 });
    expect(parseTransaction(signed.raw as Hex).nonce).toBe(4);
    expect(signed.validity).toEqual({ nonce: 4 });
    expect(rpc.calls.some((c) => c.method === "eth_getTransactionCount")).toBe(false);
  });

  it("reads fresh fees on every sign (no caching across signatures)", async () => {
    const { driver, rpc } = await driverWith("ethereum", { eth_getTransactionCount: () => "0x0", ...gasHandlers });
    const key = driver.parseSecret(KEY_HEX);
    await driver.sign(transferTx(OTHER, 1n), key);
    await driver.sign(transferTx(OTHER, 1n), key);
    expect(rpc.calls.filter((c) => c.method === "eth_feeHistory")).toHaveLength(2);
  });

  it("BSC signs legacy transactions: economy = network minimum, standard = eth_gasPrice, fast = 1.5x", async () => {
    const { driver, rpc } = await driverWith("bsc", { eth_getTransactionCount: () => "0x0", ...gasHandlers });
    const key = driver.parseSecret(KEY_HEX);
    const priceOf = async (feeLevel?: "economy" | "standard" | "fast") =>
      parseTransaction((await driver.sign(transferTx(OTHER, 1n), key, feeLevel ? { feeLevel } : undefined)).raw as Hex);
    expect(await priceOf("economy")).toMatchObject({ type: "legacy", chainId: 56, gasPrice: 50_000_000n });
    expect(await priceOf("standard")).toMatchObject({ gasPrice: 70_000_000n });
    expect(await priceOf("fast")).toMatchObject({ gasPrice: 105_000_000n });
    expect(await priceOf()).toMatchObject({ gasPrice: 70_000_000n });
    expect(rpc.calls.some((c) => c.method === "eth_feeHistory")).toBe(false);
  });

  it("BSC never prices below the network minimum even when the node reports less", async () => {
    const { driver } = await driverWith("bsc", { eth_getTransactionCount: () => "0x0", ...gasHandlers, eth_gasPrice: () => "0x989680" });
    const signed = await driver.sign(transferTx(OTHER, 1n), driver.parseSecret(KEY_HEX));
    expect(parseTransaction(signed.raw as Hex)).toMatchObject({ gasPrice: 50_000_000n });
  });

  it("BSC testnet uses its own minimum (0.1 gwei) and chain id 97; Sepolia uses fee history and chain id 11155111", async () => {
    const bscTestnet = await driverWith("bsc-testnet", { eth_getTransactionCount: () => "0x1", ...gasHandlers, eth_gasPrice: () => "0x5f5e100" });
    const economy = await bscTestnet.driver.sign(transferTx(OTHER, 1n), bscTestnet.driver.parseSecret(KEY_HEX), { feeLevel: "economy" });
    expect(parseTransaction(economy.raw as Hex)).toMatchObject({ type: "legacy", chainId: 97, gasPrice: 100_000_000n });

    const sepolia = await driverWith("sepolia", { eth_getTransactionCount: () => "0x1", ...gasHandlers });
    const signed = await sepolia.driver.sign(transferTx(OTHER, 1n), sepolia.driver.parseSecret(KEY_HEX), { feeLevel: "economy" });
    expect(parseTransaction(signed.raw as Hex)).toMatchObject({ type: "eip1559", chainId: 11155111, maxPriorityFeePerGas: 10_000_000n });
  });

  it("rejects an unknown fee level", async () => {
    const { driver } = await driverWith("ethereum", { eth_getTransactionCount: () => "0x0", ...gasHandlers });
    await expect(driver.sign(transferTx(OTHER, 1n), driver.parseSecret(KEY_HEX), { feeLevel: "turbo" as never })).rejects.toThrow(/Unknown fee level/);
  });

  it("honours an explicit gas limit and skips estimation", async () => {
    const { driver, rpc } = await driverWith("ethereum", { eth_getTransactionCount: () => "0x0", ...gasHandlers });
    const tx: PreparedTx = { label: "x", payload: { to: OTHER, data: "0x", value: "0", gas: "50000" } };
    const signed = await driver.sign(tx, driver.parseSecret(KEY_HEX));
    expect(parseTransaction(signed.raw as Hex).gas).toBe(50_000n);
    expect(rpc.calls.some((c) => c.method === "eth_estimateGas")).toBe(false);
  });

  it("refuses to sign a transaction that would revert, with the reason", async () => {
    const { driver } = await driverWith("ethereum", {
      eth_getTransactionCount: () => "0x0",
      ...gasHandlers,
      eth_estimateGas: () => {
        throw new RpcError("execution reverted: STF", 3);
      },
    });
    await expect(driver.sign(transferTx(OTHER, 1n), driver.parseSecret(KEY_HEX))).rejects.toThrow(/would fail.*STF/);
  });

  it("rejects a malformed payload and a short key", async () => {
    const { driver } = await driverWith("ethereum", {});
    await expect(driver.sign({ label: "x", payload: { nope: true } }, driver.parseSecret(KEY_HEX))).rejects.toThrow();
    await expect(driver.sign(transferTx(OTHER, 1n), new Uint8Array(5))).rejects.toThrow(/32 bytes/);
  });
});

describe("simulate", () => {
  const revertData = encodeErrorResult({
    abi: [{ type: "error", name: "Error", inputs: [{ type: "string", name: "message" }] }],
    errorName: "Error",
    args: ["TransferHelper: TRANSFER_FROM_FAILED"],
  });

  it("returns the estimated fee: gas * effective price (base fee + standard tip)", async () => {
    const { driver } = await driverWith("ethereum", { eth_call: () => "0x", ...gasHandlers });
    const result = await driver.simulate(transferTx(OTHER, 1n), KEY_ADDRESS);
    expect(result).toEqual({ ok: true, error: null, fee: 21_000n * 1_050_000_000n, gas: 21_000n, amountOut: null }); // 1 gwei base + 0.05 tip, effective price
  });

  it("reports a revert as ok:false with the decoded reason", async () => {
    const { driver } = await driverWith("ethereum", {
      eth_call: () => {
        throw new RpcError("execution reverted", 3, revertData);
      },
      ...gasHandlers,
    });
    const result = await driver.simulate(transferTx(OTHER, 1n), KEY_ADDRESS);
    expect(result).toEqual({ ok: false, error: "TransferHelper: TRANSFER_FROM_FAILED", fee: null, amountOut: null });
  });

  it("rethrows RPC failures instead of calling them a revert", async () => {
    const { driver } = await driverWith("ethereum", { ...gasHandlers }); // no eth_call handler: -32601
    await expect(driver.simulate(transferTx(OTHER, 1n), KEY_ADDRESS)).rejects.toThrow();
  });
});

describe("broadcast", () => {
  const signed: SignedTx = { hash: HASH_A, raw: "0x02aa", validity: { nonce: 5 } };

  it("sends the raw transaction", async () => {
    const { driver, rpc } = await driverWith("ethereum", { eth_sendRawTransaction: () => HASH_A });
    await driver.broadcast(signed);
    expect(rpc.calls[0]).toEqual({ method: "eth_sendRawTransaction", params: ["0x02aa"] });
  });

  it.each(["already known", "known transaction: 0xabc", "transaction already imported"])("treats '%s' as success", async (message) => {
    const { driver } = await driverWith("ethereum", {
      eth_sendRawTransaction: () => {
        throw new RpcError(message);
      },
    });
    await expect(driver.broadcast(signed)).resolves.toBeUndefined();
  });

  it("nonce too low is success only when the tx itself has a receipt", async () => {
    const nonceTooLow = () => {
      throw new RpcError("nonce too low");
    };
    const mined = await driverWith("ethereum", { eth_sendRawTransaction: nonceTooLow, eth_getTransactionReceipt: () => rpcReceipt() });
    await expect(mined.driver.broadcast(signed)).resolves.toBeUndefined();

    const replaced = await driverWith("ethereum", { eth_sendRawTransaction: nonceTooLow, eth_getTransactionReceipt: () => null });
    await expect(replaced.driver.broadcast(signed)).rejects.toThrow(/nonce too low/i);
  });

  it("propagates other errors", async () => {
    const { driver } = await driverWith("ethereum", {
      eth_sendRawTransaction: () => {
        throw new RpcError("replacement transaction underpriced");
      },
    });
    await expect(driver.broadcast(signed)).rejects.toThrow(/underpriced/);
  });
});

describe("getTxStatus", () => {
  const TOKEN = "0x1111111111111111111111111111111111111111";
  const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const topic = (address: string) => pad(address as Hex, { size: 32 });
  const log = (address: string, to: string, value: bigint) => ({
    address,
    topics: [TRANSFER, topic(OTHER), topic(to)],
    data: uint(value),
    blockNumber: "0x64",
    transactionHash: HASH_A,
    transactionIndex: "0x0",
    blockHash: `0x${"b".repeat(64)}`,
    logIndex: "0x0",
    removed: false,
  });

  async function signedTx(): Promise<SignedTx> {
    const { driver } = await driverWith("ethereum", { eth_getTransactionCount: () => "0x7", ...gasHandlers });
    return { ...(await driver.sign(transferTx(OTHER, 1n), driver.parseSecret(KEY_HEX))), hash: HASH_A };
  }

  it("confirmed: fee from gasUsed * effectiveGasPrice, amountOut sums Transfer logs to the owner", async () => {
    const signed = await signedTx();
    const { driver } = await driverWith("ethereum", {
      eth_getTransactionReceipt: () =>
        rpcReceipt({
          logs: [
            log(TOKEN, KEY_ADDRESS, 1000n),
            log(TOKEN, KEY_ADDRESS, 234n),
            log(TOKEN, OTHER, 99_999n), // someone else
            log(USDC, KEY_ADDRESS, 77_777n), // other token
          ],
        }),
    });
    const status = await driver.getTxStatus(signed, { owner: KEY_ADDRESS, asset: TOKEN });
    expect(status).toEqual({ state: "confirmed", fee: 21_000n * 1_000_000_000n, height: 100n, amountOut: 1234n });
    expect(await driver.getTxStatus(signed)).toMatchObject({ state: "confirmed", amountOut: null });
    expect(await driver.getTxStatus(signed, { owner: KEY_ADDRESS, asset: "native" })).toMatchObject({ amountOut: null });
  });

  it("failed: reports the revert reason found by replaying the call", async () => {
    const signed = await signedTx();
    const data = encodeErrorResult({
      abi: [{ type: "error", name: "Error", inputs: [{ type: "string", name: "message" }] }],
      errorName: "Error",
      args: ["STF"],
    });
    const { driver } = await driverWith("ethereum", {
      eth_getTransactionReceipt: () => rpcReceipt({ status: "0x0" }),
      eth_getTransactionByHash: () => ({
        hash: HASH_A,
        nonce: "0x7",
        blockHash: `0x${"b".repeat(64)}`,
        blockNumber: "0x64",
        transactionIndex: "0x0",
        from: KEY_ADDRESS,
        to: OTHER,
        value: "0x0",
        gas: "0x5208",
        gasPrice: "0x3b9aca00",
        input: "0x",
        type: "0x0",
        v: "0x25",
        r: `0x${"1".repeat(64)}`,
        s: `0x${"2".repeat(64)}`,
      }),
      eth_call: () => {
        throw new RpcError("execution reverted", 3, data);
      },
    });
    expect(await driver.getTxStatus(signed)).toEqual({ state: "failed", fee: 21_000n * 1_000_000_000n, error: "STF", height: 100n });
  });

  const HEAD = { eth_blockNumber: () => "0x64" }; // 100; the driver under test settles 3 blocks behind the head: block 97 = 0x61

  it("pending while the sender's nonce has not moved past ours", async () => {
    const signed = await signedTx();
    const { driver } = await driverWith("ethereum", {
      ...HEAD,
      eth_getTransactionReceipt: () => null,
      eth_getTransactionCount: () => "0x7",
    });
    expect(await driver.getTxStatus(signed)).toEqual({ state: "pending" });
  });

  it("expired when another tx consumed the nonce and ours never landed", async () => {
    const signed = await signedTx();
    const { driver, rpc } = await driverWith("ethereum", {
      ...HEAD,
      eth_getTransactionReceipt: () => null,
      eth_getTransactionCount: () => "0x8",
    });
    expect(await driver.getTxStatus(signed)).toEqual({ state: "expired" });
    expect(rpc.calls.filter((c) => c.method === "eth_getTransactionReceipt")).toHaveLength(2); // re-checked before giving up
  });

  it("does not call a tx expired when it was mined between the receipt and nonce reads", async () => {
    const signed = await signedTx();
    let receiptReads = 0;
    const { driver } = await driverWith("ethereum", {
      ...HEAD,
      eth_getTransactionReceipt: () => (++receiptReads === 1 ? null : rpcReceipt()),
      eth_getTransactionCount: () => "0x8",
    });
    expect(await driver.getTxStatus(signed)).toMatchObject({ state: "confirmed" });
  });

  it("only counts the nonce as used once it is used at confirmation depth, not in the newest blocks", async () => {
    // A node that is ahead (nonce already 8 at the head) next to one that has no receipt yet must not make our tx look replaced.
    const signed = await signedTx();
    const { driver, rpc } = await driverWith("ethereum", {
      ...HEAD,
      eth_getTransactionReceipt: () => null,
      eth_getTransactionCount: ([, block]) => (block === "0x61" ? "0x7" : "0x8"),
    });
    expect(await driver.getTxStatus(signed)).toEqual({ state: "pending" });
    const nonceReads = rpc.calls.filter((c) => c.method === "eth_getTransactionCount");
    expect(nonceReads.map((c) => c.params[1])).toEqual(["0x61"]);

    const settled = await driverWith("ethereum", {
      ...HEAD,
      eth_getTransactionReceipt: () => null,
      eth_getTransactionCount: () => "0x8",
    });
    expect(await settled.driver.getTxStatus(signed)).toEqual({ state: "expired" });
  });

  describe("native coin received", () => {
    const WITHDRAWAL = "0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65";
    const unwrap = (wad: bigint) => ({ ...log(WETH, KEY_ADDRESS, 0n), topics: [WITHDRAWAL, topic(OTHER)], data: uint(wad) });
    const hex = (n: bigint) => `0x${n.toString(16)}`;
    const fee = 21_000n * 1_000_000_000n;
    const E18 = 10n ** 18n;
    const balances =
      (before: bigint, after: bigint): RpcHandler =>
      ([, block]) =>
        hex(block === "0x64" ? after : before);
    const receiptFrom = (from: string, wad: bigint) => rpcReceipt({ from, logs: [unwrap(wad)] });
    const watch = { owner: KEY_ADDRESS, asset: "native" };

    it("is the unwrap amount when the balance moved by at least that much", async () => {
      const signed = await signedTx();
      const { driver } = await driverWith("ethereum", {
        eth_getTransactionReceipt: () => receiptFrom(KEY_ADDRESS, 1000n),
        eth_getBalance: balances(E18, E18 + 5000n - fee), // a deposit landed in the same block: balance moved more
      });
      expect(await driver.getTxStatus(signed, watch)).toMatchObject({ state: "confirmed", amountOut: 1000n });
    });

    it("is the balance change plus the fee when that is lower than the unwrap amount", async () => {
      const signed = await signedTx();
      const { driver } = await driverWith("ethereum", {
        eth_getTransactionReceipt: () => receiptFrom(KEY_ADDRESS, 1000n),
        eth_getBalance: balances(E18, E18 + 600n - fee),
      });
      expect(await driver.getTxStatus(signed, watch)).toMatchObject({ amountOut: 600n });
    });

    it("falls back to the unwrap amount when historical balances are not served, and to null without any reading", async () => {
      const signed = await signedTx();
      const pruned = () => {
        throw new RpcError("missing trie node");
      };
      const withEvent = await driverWith("ethereum", { eth_getTransactionReceipt: () => receiptFrom(KEY_ADDRESS, 1000n), eth_getBalance: pruned });
      expect(await withEvent.driver.getTxStatus(signed, watch)).toMatchObject({ amountOut: 1000n });
      const nothing = await driverWith("ethereum", { eth_getTransactionReceipt: () => rpcReceipt({ from: KEY_ADDRESS }), eth_getBalance: pruned });
      expect(await nothing.driver.getTxStatus(signed, watch)).toMatchObject({ amountOut: null });
    });
  });
});

describe("transfers", () => {
  const driver = offlineDriver();

  it("builds a native value transfer", async () => {
    const [tx, ...rest] = await driver.buildTransfer(KEY_ADDRESS, "native", OTHER, 5n);
    expect(rest).toHaveLength(0);
    expect(tx?.label).toBe("transfer");
    expect(parseTxPayload(tx?.payload)).toMatchObject({ to: OTHER, data: "0x", value: 5n });
  });

  it("builds an ERC-20 transfer to the token contract", async () => {
    const [tx] = await driver.buildTransfer(KEY_ADDRESS, "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", OTHER, 9n);
    const parsed = parseTxPayload(tx?.payload);
    expect(parsed.to).toBe(USDC);
    expect(parsed.value).toBe(0n);
    expect(decodeFunctionData({ abi: erc20Abi, data: parsed.data }).args).toEqual([getAddress(OTHER), 9n]);
  });

  it("rejects zero amounts and bad addresses", async () => {
    await expect(driver.buildTransfer(KEY_ADDRESS, "native", OTHER, 0n)).rejects.toThrow();
    await expect(driver.buildTransfer(KEY_ADDRESS, "native", "0x12", 1n)).rejects.toThrow();
    await expect(driver.buildTransfer(KEY_ADDRESS, "0xnope", OTHER, 1n)).rejects.toThrow();
  });

  it("estimates a transfer's fee: gas at the effective price, and at most what sign() makes the balance cover", async () => {
    const expected = { ethereum: 21_000n * 1_050_000_000n, bsc: 21_000n * 70_000_000n }; // 1 gwei base + 0.05 tip; BSC 0.07 gwei
    for (const chain of ["ethereum", "bsc"] as const) {
      const { driver } = await driverWith(chain, { eth_getTransactionCount: () => "0x0", ...gasHandlers });
      const estimate = await driver.estimateTransferFee(KEY_ADDRESS, "native", OTHER, "standard");
      const signed = parseTransaction((await driver.sign(transferTx(OTHER, 1n), driver.parseSecret(KEY_HEX))).raw as Hex);
      // The node refuses a sender that doesn't hold value + gas limit x max fee per gas, however little the tx ends up paying.
      expect(estimate, chain).toEqual({ fee: expected[chain], maxFee: signed.gas! * (signed.maxFeePerGas ?? signed.gasPrice!) });
    }
  });
});

describe("quote guards (no network needed)", () => {
  const driver = offlineDriver();
  const req = { assetIn: "native", assetOut: USDC, amountIn: 10n ** 18n, slippageBps: 50, wallet: KEY_ADDRESS };

  it("refuses a zero amount, a same-asset swap and unsupported DEXes", async () => {
    await expect(driver.quote({ ...req, amountIn: 0n })).rejects.toThrow(/positive/);
    await expect(driver.quote({ ...req, assetOut: WETH })).rejects.toThrow(/same asset/);
    await expect(driver.quote({ ...req, assetOut: "native" })).rejects.toThrow(/same asset/); // native -> native
    await expect(driver.quote({ ...req, assetIn: WETH, assetOut: "native" })).rejects.toThrow(/same asset/); // unwrap is not a swap
    await expect(driver.quote({ ...req, dexes: ["jupiter"] })).rejects.toThrow(/No supported DEX/);
  });

  it("rejects an invalid token address before touching the network", async () => {
    await expect(driver.quote({ ...req, assetOut: "0x123" })).rejects.toThrow(/Invalid EVM address/);
  });
});

describe("buildSwap", () => {
  const v3 = (over: Partial<SwapQuote> = {}): SwapQuote => ({
    dex: "uniswap-v3",
    assetIn: "native",
    assetOut: USDC,
    amountIn: 10n ** 18n,
    expectedOut: 2_000_000_000n,
    minOut: 1_990_000_000n,
    priceImpactBps: 1,
    route: "WETH → USDC (uniswap-v3 0.05%)",
    liquidityUsd: null,
    gasEstimate: null,
    payload: { v: 1, kind: "v3", path: [WETH, USDC], fees: [500], nativeIn: true, nativeOut: false },
    quotedAt: Date.now(),
    ...over,
  });
  const uniswapV3Router = (() => {
    const d = EVM_CHAIN_CONFIG.ethereum.dexes.find((x) => x.id === "uniswap-v3");
    if (!d) throw new Error("config");
    return d.router;
  })();

  it("native input needs no approval: one swap tx carrying the value", async () => {
    const txs = await offlineDriver().buildSwap(v3(), KEY_ADDRESS, OTHER);
    expect(txs).toHaveLength(1);
    const swap = txs[0] as PreparedTx;
    expect(swap.label).toBe("swap");
    expect(swap.dependsOnPrevious).toBeUndefined();
    const parsed = parseTxPayload(swap.payload);
    expect(parsed.to).toBe(uniswapV3Router.toLowerCase());
    expect(parsed.value).toBe(10n ** 18n);
    const outer = decodeFunctionData({ abi: swapRouter02Abi, data: parsed.data });
    expect(outer.functionName).toBe("multicall");
    const inner = (outer.args as [bigint, Hex[]])[1][0] as Hex;
    const exact = decodeFunctionData({ abi: swapRouter02Abi, data: inner });
    expect((exact.args as unknown as [{ recipient: string; amountOutMinimum: bigint }])[0]).toMatchObject({
      recipient: getAddress(OTHER),
      amountOutMinimum: 1_990_000_000n,
    });
    // The payload is JSON-serialisable: bigints only appear as strings.
    expect(() => JSON.stringify(txs)).not.toThrow();
  });

  it("PancakeSwap V3 and V2 build against their own routers", async () => {
    const bsc = offlineDriver("bsc");
    const wbnb = EVM_CHAIN_CONFIG.bsc.wrappedNative.address.toLowerCase();
    const cake = "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82";
    const pancakeV3 = await bsc.buildSwap(
      v3({ dex: "pancake-v3", assetOut: cake, payload: { v: 1, kind: "v3", path: [wbnb, cake], fees: [2500], nativeIn: true, nativeOut: false } }),
      KEY_ADDRESS,
      KEY_ADDRESS,
    );
    expect(decodeFunctionData({ abi: swapRouterAbi, data: parseTxPayload(pancakeV3[0]?.payload).data }).functionName).toBe("exactInput");

    const pancakeV2 = await bsc.buildSwap(
      v3({ dex: "pancake-v2", assetOut: cake, payload: { v: 1, kind: "v2", path: [wbnb, cake], fees: [], nativeIn: true, nativeOut: false } }),
      KEY_ADDRESS,
      KEY_ADDRESS,
    );
    expect(decodeFunctionData({ abi: v2RouterAbi, data: parseTxPayload(pancakeV2[0]?.payload).data }).functionName).toBe(
      "swapExactETHForTokensSupportingFeeOnTransferTokens",
    );
  });

  it("refuses a quote older than 60 seconds", async () => {
    await expect(offlineDriver().buildSwap(v3({ quotedAt: Date.now() - 61_000 }), KEY_ADDRESS, OTHER)).rejects.toThrow(/61s old/);
    await expect(offlineDriver().buildSwap(v3({ quotedAt: Date.now() - 30_000 }), KEY_ADDRESS, OTHER)).resolves.toHaveLength(1);
  });

  it("refuses unprotected, inconsistent or unknown quotes", async () => {
    const d = offlineDriver();
    await expect(d.buildSwap(v3({ minOut: 0n }), KEY_ADDRESS, OTHER)).rejects.toThrow(/minimum output/);
    await expect(d.buildSwap(v3({ dex: "pancake-v3" }), KEY_ADDRESS, OTHER)).rejects.toThrow(/not configured/);
    await expect(d.buildSwap(v3({ assetOut: OTHER }), KEY_ADDRESS, OTHER)).rejects.toThrow(/does not match/);
    await expect(d.buildSwap(v3({ payload: { v: 1, kind: "v3" } }), KEY_ADDRESS, OTHER)).rejects.toThrow();
    await expect(
      d.buildSwap(v3({ payload: { v: 1, kind: "v2", path: [WETH, USDC], fees: [], nativeIn: true, nativeOut: false } }), KEY_ADDRESS, OTHER),
    ).rejects.toThrow(/payload is v2/);
    await expect(d.buildSwap(v3(), "0x12", OTHER)).rejects.toThrow(/Invalid EVM address/);
  });

  describe("token input", () => {
    const tokenQuote = v3({
      assetIn: USDC,
      assetOut: "0x6b175474e89094c44da98b954eedeac495271d0f",
      amountIn: 1_000_000n,
      minOut: 990n,
      payload: { v: 1, kind: "v3", path: [USDC, "0x6b175474e89094c44da98b954eedeac495271d0f"], fees: [100], nativeIn: false, nativeOut: false },
    });

    it("approves the exact amount first when the allowance is insufficient", async () => {
      const { driver } = await driverWith("ethereum", { eth_call: () => uint(0n) });
      const txs = await driver.buildSwap(tokenQuote, KEY_ADDRESS, KEY_ADDRESS);
      expect(txs.map((t) => [t.label, t.dependsOnPrevious ?? false])).toEqual([
        ["approve", false],
        ["swap", true],
      ]);
      const approve = parseTxPayload(txs[0]?.payload);
      expect(approve.to).toBe(USDC);
      expect(decodeFunctionData({ abi: erc20Abi, data: approve.data }).args).toEqual([uniswapV3Router, 1_000_000n]);
    });

    it("resets a stale non-zero allowance first (USDT-style approve)", async () => {
      const { driver } = await driverWith("ethereum", { eth_call: () => uint(5n) });
      const txs = await driver.buildSwap(tokenQuote, KEY_ADDRESS, KEY_ADDRESS);
      expect(txs.map((t) => t.label)).toEqual(["approve-reset", "approve", "swap"]);
      expect(txs.map((t) => t.dependsOnPrevious ?? false)).toEqual([false, true, true]);
      expect(decodeFunctionData({ abi: erc20Abi, data: parseTxPayload(txs[0]?.payload).data }).args).toEqual([uniswapV3Router, 0n]);
    });

    it("skips the approval when the allowance already covers the amount", async () => {
      const { driver } = await driverWith("ethereum", { eth_call: () => uint(10n ** 30n) });
      const txs = await driver.buildSwap(tokenQuote, KEY_ADDRESS, KEY_ADDRESS);
      expect(txs.map((t) => t.label)).toEqual(["swap"]);
      expect(txs[0]?.dependsOnPrevious).toBeUndefined();
    });
  });
});

describe("buildSwap with native output (gas top-up)", () => {
  const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f";
  const toNative = (over: Partial<SwapQuote> = {}): SwapQuote => ({
    dex: "uniswap-v3",
    assetIn: USDC,
    assetOut: "native",
    amountIn: 5_000_000n,
    expectedOut: 2_000_000_000_000_000n,
    minOut: 1_990_000_000_000_000n,
    priceImpactBps: 1,
    route: "USDC → WETH (uniswap-v3 0.05%) → ETH",
    liquidityUsd: null,
    gasEstimate: null,
    payload: { v: 1, kind: "v3", path: [USDC, WETH], fees: [500], nativeIn: false, nativeOut: true },
    quotedAt: Date.now(),
    ...over,
  });
  const routerOf = (chain: "ethereum" | "bsc", id: string) => {
    const dex = EVM_CHAIN_CONFIG[chain].dexes.find((d) => d.id === id);
    if (!dex) throw new Error("config");
    return dex.router;
  };

  it("Uniswap V3: approve, then multicall(exactInput to the router, unwrapWETH9 to the recipient)", async () => {
    const { driver } = await driverWith("ethereum", { eth_call: () => uint(0n) });
    const txs = await driver.buildSwap(toNative(), KEY_ADDRESS, OTHER);
    expect(txs.map((t) => t.label)).toEqual(["approve", "swap"]);
    const swap = parseTxPayload(txs[1]?.payload);
    expect(swap.to).toBe(routerOf("ethereum", "uniswap-v3").toLowerCase());
    expect(swap.value).toBe(0n);
    const [, steps] = decodeFunctionData({ abi: swapRouter02Abi, data: swap.data }).args as unknown as [bigint, Hex[]];
    const unwrap = decodeFunctionData({ abi: swapRouter02Abi, data: steps[1] as Hex });
    expect(unwrap).toMatchObject({ functionName: "unwrapWETH9", args: [1_990_000_000_000_000n, getAddress(OTHER)] });
  });

  it("PancakeSwap V2: swapExactTokensForETH variant to the recipient", async () => {
    const { driver } = await driverWith("bsc", { eth_call: () => uint(10n ** 30n) });
    const cake = "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82";
    const wbnb = EVM_CHAIN_CONFIG.bsc.wrappedNative.address.toLowerCase();
    const txs = await driver.buildSwap(
      toNative({
        dex: "pancake-v2",
        assetIn: cake,
        payload: { v: 1, kind: "v2", path: [cake, wbnb], fees: [], nativeIn: false, nativeOut: true },
      }),
      KEY_ADDRESS,
      OTHER,
    );
    expect(txs.map((t) => t.label)).toEqual(["swap"]);
    const decoded = decodeFunctionData({ abi: v2RouterAbi, data: parseTxPayload(txs[0]?.payload).data });
    expect(decoded.functionName).toBe("swapExactTokensForETHSupportingFeeOnTransferTokens");
    expect((decoded.args as unknown as unknown[])[3]).toBe(getAddress(OTHER));
  });

  it("PancakeSwap V3: multicall(bytes[]) with the router as the intermediate recipient", async () => {
    const { driver } = await driverWith("bsc", { eth_call: () => uint(10n ** 30n) });
    const cake = "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82";
    const wbnb = EVM_CHAIN_CONFIG.bsc.wrappedNative.address.toLowerCase();
    const txs = await driver.buildSwap(
      toNative({
        dex: "pancake-v3",
        assetIn: cake,
        payload: { v: 1, kind: "v3", path: [cake, wbnb], fees: [2500], nativeIn: false, nativeOut: true },
      }),
      KEY_ADDRESS,
      OTHER,
    );
    const [steps] = decodeFunctionData({ abi: swapRouterAbi, data: parseTxPayload(txs[0]?.payload).data }).args as unknown as [Hex[]];
    const exact = decodeFunctionData({ abi: swapRouterAbi, data: steps[0] as Hex });
    expect((exact.args as unknown as [{ recipient: string }])[0].recipient).toBe(getAddress(routerOf("bsc", "pancake-v3")));
  });

  it("refuses a quote whose payload disagrees with a native output", async () => {
    const d = offlineDriver();
    const wrongPayload = { v: 1, kind: "v3", path: [USDC, WETH], fees: [500], nativeIn: false, nativeOut: false };
    await expect(d.buildSwap(toNative({ payload: wrongPayload }), KEY_ADDRESS, OTHER)).rejects.toThrow(/does not match/);
    // Path must end at the wrapped native, not at an arbitrary token.
    const wrongPath = { ...wrongPayload, nativeOut: true, path: [USDC, DAI] };
    await expect(d.buildSwap(toNative({ payload: wrongPath }), KEY_ADDRESS, OTHER)).rejects.toThrow(/does not match/);
  });
});

describe("estimateSwapFee", () => {
  it("Ethereum: 150k gas * (base fee + level tip)", async () => {
    const { driver } = await driverWith("ethereum", gasHandlers);
    expect(await driver.estimateSwapFee("economy")).toBe(150_000n * 1_010_000_000n);
    expect(await driver.estimateSwapFee("standard")).toBe(150_000n * 1_050_000_000n);
    expect(await driver.estimateSwapFee("fast")).toBe(150_000n * 2_250_000_000n);
  });

  it("BSC: 150k gas * gas price of the level", async () => {
    const { driver } = await driverWith("bsc", gasHandlers);
    expect(await driver.estimateSwapFee("economy")).toBe(150_000n * 50_000_000n);
    expect(await driver.estimateSwapFee("standard")).toBe(150_000n * 70_000_000n);
    expect(await driver.estimateSwapFee("fast")).toBe(150_000n * 105_000_000n);
  });

  it("caches the fee market for 30 seconds, then reads again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { driver, rpc } = await driverWith("ethereum", gasHandlers);
      const reads = () => rpc.calls.filter((c) => c.method === "eth_feeHistory").length;
      await driver.estimateSwapFee("economy");
      await driver.estimateSwapFee("fast");
      expect(reads()).toBe(1);
      vi.setSystemTime(Date.now() + 29_000);
      await driver.estimateSwapFee("standard");
      expect(reads()).toBe(1);
      vi.setSystemTime(Date.now() + 2_000);
      await driver.estimateSwapFee("standard");
      expect(reads()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects an unknown level", async () => {
    const { driver } = await driverWith("ethereum", gasHandlers);
    await expect(driver.estimateSwapFee("turbo" as never)).rejects.toThrow(/Unknown fee level/);
  });
});

describe("estimateApprovalFee", () => {
  it("50k gas at the same price as a swap of the level, from the same read of the fee market", async () => {
    const { driver, rpc } = await driverWith("ethereum", gasHandlers);
    expect(await driver.estimateApprovalFee("economy")).toBe(50_000n * 1_010_000_000n);
    expect(await driver.estimateApprovalFee("fast")).toBe(50_000n * 2_250_000_000n);
    await driver.estimateSwapFee("standard");
    expect(rpc.calls.filter((c) => c.method === "eth_feeHistory")).toHaveLength(1);
  });
});
