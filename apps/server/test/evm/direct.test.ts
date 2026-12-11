import { decodeFunctionData, getAddress, pad, toHex } from "viem";
import type { Address, Hex } from "viem";
import { afterEach, describe, expect, it } from "vitest";
import type { ChainKey } from "@diversify/shared";
import { DirectUnsupportedError, type PreparedTx, type SignedTx, type SwapQuote } from "../../src/chains/types.ts";
import { erc20Abi, swapRouter02Abi, swapRouterAbi, v2RouterAbi } from "../../src/chains/evm/abis.ts";
import { EVM_CHAIN_CONFIG } from "../../src/chains/evm/dexes.ts";
import { EvmDriver } from "../../src/chains/evm/index.ts";
import { ADDRESS_THIS, SWAP_DEADLINE_SECONDS, parseTxPayload } from "../../src/chains/evm/swap.ts";
import { HASH_A, RpcError, rpcFeeHistory, rpcReceipt, startFakeRpc } from "./fake-rpc.ts";
import type { FakeRpc, RpcHandler } from "./fake-rpc.ts";

/**
 * Direct delivery on the EVM routers: the swap is signed by the wallet (A) and pays the recipient (B) itself. For every router
 * form the decoded calldata must name B as the final receiver, never A, and keep the router, amounts and deadline.
 */

const A = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf";
const B = "0x1111111111111111111111111111111111111111";
const TOKEN = "0x3333333333333333333333333333333333333333"; // an ordinary token: not the wrapped coin, not a stablecoin
const WETH = EVM_CHAIN_CONFIG.ethereum.wrappedNative.address.toLowerCase();
const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const WBNB = EVM_CHAIN_CONFIG.bsc.wrappedNative.address.toLowerCase();
const BUSD_LIKE = EVM_CHAIN_CONFIG.bsc.stables[0]!.address.toLowerCase();
const UNREACHABLE = "http://127.0.0.1:1";
const uint = (n: bigint): Hex => pad(toHex(n), { size: 32 });

const servers: FakeRpc[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});
async function driverWith(chain: ChainKey, handlers: Record<string, RpcHandler>) {
  const rpc = await startFakeRpc(handlers);
  servers.push(rpc);
  return { driver: new EvmDriver({ chain, rpcUrls: [rpc.url], confirmations: 3 }), rpc };
}
const offline = (chain: ChainKey = "ethereum") => new EvmDriver({ chain, rpcUrls: [UNREACHABLE], confirmations: 3 });

const routerOf = (chain: "ethereum" | "bsc", id: string) => EVM_CHAIN_CONFIG[chain].dexes.find((d) => d.id === id)!.router.toLowerCase();

interface Case {
  name: string;
  chain: "ethereum" | "bsc";
  dex: SwapQuote["dex"];
  kind: "v2" | "v3";
  path: string[];
  fees: number[];
  nativeIn: boolean;
  nativeOut: boolean;
}
const CASES: Case[] = [
  { name: "Uniswap V2 token → token", chain: "ethereum", dex: "uniswap-v2", kind: "v2", path: [USDC, TOKEN], fees: [], nativeIn: false, nativeOut: false },
  { name: "Uniswap V2 coin → token", chain: "ethereum", dex: "uniswap-v2", kind: "v2", path: [WETH, TOKEN], fees: [], nativeIn: true, nativeOut: false },
  { name: "Uniswap V2 token → coin", chain: "ethereum", dex: "uniswap-v2", kind: "v2", path: [TOKEN, WETH], fees: [], nativeIn: false, nativeOut: true },
  { name: "Uniswap V2 multi-hop", chain: "ethereum", dex: "uniswap-v2", kind: "v2", path: [USDC, WETH, TOKEN], fees: [], nativeIn: false, nativeOut: false },
  { name: "PancakeSwap V2 token → token", chain: "bsc", dex: "pancake-v2", kind: "v2", path: [BUSD_LIKE, TOKEN], fees: [], nativeIn: false, nativeOut: false },
  { name: "PancakeSwap V2 coin → token", chain: "bsc", dex: "pancake-v2", kind: "v2", path: [WBNB, TOKEN], fees: [], nativeIn: true, nativeOut: false },
  { name: "PancakeSwap V2 token → coin", chain: "bsc", dex: "pancake-v2", kind: "v2", path: [TOKEN, WBNB], fees: [], nativeIn: false, nativeOut: true },
  {
    name: "Uniswap V3 token → token (stablecoin out)",
    chain: "ethereum",
    dex: "uniswap-v3",
    kind: "v3",
    path: [TOKEN, USDC],
    fees: [3000],
    nativeIn: false,
    nativeOut: false,
  },
  {
    name: "Uniswap V3 coin → token (stablecoin out)",
    chain: "ethereum",
    dex: "uniswap-v3",
    kind: "v3",
    path: [WETH, USDC],
    fees: [500],
    nativeIn: true,
    nativeOut: false,
  },
  { name: "Uniswap V3 token → coin", chain: "ethereum", dex: "uniswap-v3", kind: "v3", path: [USDC, WETH], fees: [500], nativeIn: false, nativeOut: true },
  {
    name: "Uniswap V3 multi-hop",
    chain: "ethereum",
    dex: "uniswap-v3",
    kind: "v3",
    path: [TOKEN, WETH, USDC],
    fees: [3000, 500],
    nativeIn: false,
    nativeOut: false,
  },
  {
    name: "PancakeSwap V3 token → token (stablecoin out)",
    chain: "bsc",
    dex: "pancake-v3",
    kind: "v3",
    path: [TOKEN, BUSD_LIKE],
    fees: [2500],
    nativeIn: false,
    nativeOut: false,
  },
  {
    name: "PancakeSwap V3 coin → token (stablecoin out)",
    chain: "bsc",
    dex: "pancake-v3",
    kind: "v3",
    path: [WBNB, BUSD_LIKE],
    fees: [500],
    nativeIn: true,
    nativeOut: false,
  },
  { name: "PancakeSwap V3 token → coin", chain: "bsc", dex: "pancake-v3", kind: "v3", path: [BUSD_LIKE, WBNB], fees: [500], nativeIn: false, nativeOut: true },
  {
    name: "PancakeSwap V3 multi-hop",
    chain: "bsc",
    dex: "pancake-v3",
    kind: "v3",
    path: [TOKEN, WBNB, BUSD_LIKE],
    fees: [2500, 500],
    nativeIn: false,
    nativeOut: false,
  },
];

const AMOUNT_IN = 5_000_000n;
const MIN_OUT = 4_900_000n;
const quoteOf = (c: Case): SwapQuote => ({
  dex: c.dex,
  assetIn: c.nativeIn ? "native" : c.path[0]!,
  assetOut: c.nativeOut ? "native" : c.path.at(-1)!,
  amountIn: AMOUNT_IN,
  expectedOut: 5_000_000n,
  minOut: MIN_OUT,
  priceImpactBps: 1,
  route: c.name,
  liquidityUsd: null,
  gasEstimate: null,
  payload: { v: 1, kind: c.kind, path: c.path, fees: c.fees, nativeIn: c.nativeIn, nativeOut: c.nativeOut },
  quotedAt: Date.now(),
});

/** What the swap tx finally pays, per its decoded calldata. */
function decodeSwap(c: Case, tx: PreparedTx): { to: string; paid: string[]; amountIn: bigint | null; minOut: bigint; deadline: bigint; value: bigint } {
  const { to, data, value } = parseTxPayload(tx.payload);
  const lower = (a: unknown) => String(a).toLowerCase();
  if (c.kind === "v2") {
    const d = decodeFunctionData({ abi: v2RouterAbi, data });
    const args = d.args as unknown as unknown[];
    const i = c.nativeIn ? 0 : 1; // [amountIn?, amountOutMin, path, to, deadline]
    return {
      to,
      paid: [lower(args[i + 2])],
      amountIn: c.nativeIn ? null : (args[0] as bigint),
      minOut: args[i] as bigint,
      deadline: args[i + 3] as bigint,
      value,
    };
  }
  if (c.dex === "uniswap-v3") {
    const outer = decodeFunctionData({ abi: swapRouter02Abi, data });
    const [deadline, steps] = outer.args as unknown as [bigint, Hex[]];
    const paid: string[] = [];
    let amountIn: bigint | null = null;
    let minOut = 0n;
    for (const step of steps) {
      const s = decodeFunctionData({ abi: swapRouter02Abi, data: step });
      if (s.functionName === "exactInput") {
        const p = (s.args as unknown as [{ recipient: string; amountIn: bigint; amountOutMinimum: bigint }])[0];
        amountIn = p.amountIn;
        minOut = p.amountOutMinimum;
        if (lower(p.recipient) !== ADDRESS_THIS) paid.push(lower(p.recipient)); // address(2) = the router itself, before the unwrap
      } else paid.push(lower((s.args as unknown as [bigint, string])[1]));
    }
    return { to, paid, amountIn, minOut, deadline, value };
  }
  // PancakeSwap V3 (classic SwapRouter): the deadline is inside the struct; native out is multicall([exactInput to the router, unwrapWETH9])
  const top = decodeFunctionData({ abi: swapRouterAbi, data });
  const calls = top.functionName === "multicall" ? (top.args as unknown as [Hex[]])[0] : [data];
  const paid: string[] = [];
  let amountIn: bigint | null = null;
  let minOut = 0n;
  let deadline = 0n;
  for (const step of calls) {
    const s = decodeFunctionData({ abi: swapRouterAbi, data: step });
    if (s.functionName === "exactInput") {
      const p = (s.args as unknown as [{ recipient: string; deadline: bigint; amountIn: bigint; amountOutMinimum: bigint }])[0];
      amountIn = p.amountIn;
      minOut = p.amountOutMinimum;
      deadline = p.deadline;
      if (lower(p.recipient) !== routerOf("bsc", "pancake-v3")) paid.push(lower(p.recipient));
    } else paid.push(lower((s.args as unknown as [bigint, string])[1]));
  }
  return { to, paid, amountIn, minOut, deadline, value };
}

describe("every router form pays the recipient, never the wallet", () => {
  for (const c of CASES) {
    it(c.name, async () => {
      // Token inputs read the allowance; a wide one means no approval is needed, so the swap is the only tx. The outputs of the V3
      // cases are stablecoins or the wrapped coin, which are not probed (an ordinary token is covered further down).
      const { driver } = await driverWith(c.chain, { eth_call: () => uint(10n ** 30n) });
      const txs = await (c.nativeIn ? offline(c.chain) : driver).buildSwap(quoteOf(c), A, B);
      const swap = txs.at(-1)!;
      expect(swap.label).toBe("swap");
      expect(swap.recipient).toBe(B);

      const out = decodeSwap(c, swap);
      const now = BigInt(Math.floor(Date.now() / 1000));
      expect(out.paid.length).toBeGreaterThan(0);
      expect(out.paid.every((p) => p === B)).toBe(true); // every receiver in the calldata is B
      expect(parseTxPayload(swap.payload).data.toLowerCase()).not.toContain(A.slice(2)); // and the wallet is nowhere in it
      expect(out.to).toBe(routerOf(c.chain, c.dex)); // the configured router, nothing else
      expect(out.value).toBe(c.nativeIn ? AMOUNT_IN : 0n);
      if (out.amountIn !== null) expect(out.amountIn).toBe(AMOUNT_IN);
      expect(out.minOut).toBe(MIN_OUT);
      expect(out.deadline).toBeGreaterThan(now);
      expect(out.deadline).toBeLessThanOrEqual(now + BigInt(SWAP_DEADLINE_SECONDS) + 2n);
    });
  }

  it("the approval of a token input goes to the router for exactly the input, signed by the wallet like before", async () => {
    const { driver } = await driverWith("ethereum", { eth_call: () => uint(0n) });
    const c = CASES[0]!;
    const txs = await driver.buildSwap(quoteOf(c), A, B);
    expect(txs.map((t) => t.label)).toEqual(["approve", "swap"]);
    const approve = parseTxPayload(txs[0]!.payload);
    expect(approve.to).toBe(USDC);
    expect(decodeFunctionData({ abi: erc20Abi, data: approve.data }).args).toEqual([getAddress(routerOf("ethereum", "uniswap-v2")), AMOUNT_IN]);
    expect(txs[0]!.recipient).toBeUndefined();
    expect(txs[1]!.dependsOnPrevious).toBe(true);
  });

  it("building for the wallet itself (no recipient change) says so too", async () => {
    const txs = await offline().buildSwap(quoteOf(CASES[1]!), A, A);
    expect(txs.at(-1)!.recipient).toBe(A);
  });
});

describe("V3 pays a third party only for tokens that can't change their own transfer rules", () => {
  // V3 checks what the POOL paid out, not what arrives: a token that takes a fee when it moves would deliver less to B unnoticed.
  const v3 = CASES.find((c) => c.name === "Uniswap V3 coin → token (stablecoin out)")!;
  const toToken = (): SwapQuote => ({ ...quoteOf({ ...v3, path: [WETH, TOKEN] }), assetOut: TOKEN });
  const OWNER_SELECTOR = "0x8da5cb5b";
  const IMPLEMENTATION_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
  const world = (over: { code?: string; implementation?: boolean; owner?: "none" | "renounced" | "active" } = {}): Record<string, RpcHandler> => ({
    eth_getCode: () => over.code ?? "0x6001",
    eth_getStorageAt: ([, slot]) => (over.implementation && slot === IMPLEMENTATION_SLOT ? uint(1n) : uint(0n)),
    eth_call: ([tx]) => {
      const { data } = tx as { data: string };
      if (!data.startsWith(OWNER_SELECTOR)) throw new RpcError(`unexpected call ${data.slice(0, 10)}`);
      if (over.owner === "active") return pad("0x00000000000000000000000000000000000dEaD1", { size: 32 });
      if (over.owner === "renounced") return uint(0n);
      throw new RpcError("execution reverted", 3); // no owner() function
    },
  });

  it("builds for a token with no owner, no proxy and code", async () => {
    const { driver } = await driverWith("ethereum", world());
    const txs = await driver.buildSwap(toToken(), A, B);
    expect(txs.at(-1)!.recipient).toBe(B);
  });

  it("builds for a token whose ownership is renounced", async () => {
    const { driver } = await driverWith("ethereum", world({ owner: "renounced" }));
    expect((await driver.buildSwap(toToken(), A, B)).at(-1)!.recipient).toBe(B);
  });

  it("refuses an upgradeable proxy, a token with an active owner, and a missing contract", async () => {
    for (const [handlers, reason] of [
      [world({ implementation: true }), /upgradeable proxy/],
      [world({ owner: "active" }), /active owner/],
      [world({ code: "0x" }), /no contract/],
    ] as const) {
      const { driver } = await driverWith("ethereum", handlers);
      const err = await driver.buildSwap(toToken(), A, B).catch((e: unknown) => e);
      expect(err, String(reason)).toBeInstanceOf(DirectUnsupportedError);
      expect((err as DirectUnsupportedError).reason).toMatch(reason);
    }
  });

  it("never builds a half answer: a refused route returns no transactions at all", async () => {
    const { driver } = await driverWith("ethereum", world({ owner: "active" }));
    let built: PreparedTx[] | null = null;
    await driver.buildSwap(toToken(), A, B).then(
      (t) => (built = t),
      () => undefined,
    );
    expect(built).toBeNull();
  });

  it("V2 needs no such check: the router tests the recipient's own balance gain against minOut", async () => {
    const { driver, rpc } = await driverWith("ethereum", world({ owner: "active", implementation: true }));
    const v2 = CASES.find((c) => c.name === "Uniswap V2 coin → token")!;
    const txs = await driver.buildSwap({ ...quoteOf({ ...v2, path: [WETH, TOKEN] }), assetOut: TOKEN }, A, B);
    expect(txs.at(-1)!.recipient).toBe(B);
    expect(rpc.calls).toEqual([]); // not even probed
  });

  it("the wrapped coin and the configured stablecoins are not probed", async () => {
    const { driver, rpc } = await driverWith("ethereum", {});
    await driver.buildSwap(quoteOf(CASES.find((c) => c.name === "Uniswap V3 coin → token (stablecoin out)")!), A, B);
    expect(rpc.calls).toEqual([]);
  });

  it("the wallet itself needs no proof: it is the account the router has always paid", async () => {
    const { driver, rpc } = await driverWith("ethereum", world({ owner: "active" }));
    await driver.buildSwap(toToken(), A, A);
    expect(rpc.calls).toEqual([]);
  });
});

describe("what arrived is measured where it was paid", () => {
  const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const topic = (address: string) => pad(address as Hex, { size: 32 });
  const log = (address: string, to: string, value: bigint) => ({
    address,
    topics: [TRANSFER, topic(A), topic(to)],
    data: uint(value),
    blockNumber: "0x64",
    transactionHash: HASH_A,
    transactionIndex: "0x0",
    blockHash: `0x${"b".repeat(64)}`,
    logIndex: "0x0",
    removed: false,
  });

  it("watching the recipient counts its Transfer logs only; the wallet's own are not the receipt", async () => {
    const gas = {
      eth_feeHistory: () => rpcFeeHistory(1_000_000_000n, [0n, 50_000_000n, 1_000_000_000n]),
      eth_estimateGas: () => "0x5208",
      eth_getTransactionCount: () => "0x7",
    };
    const signing = await driverWith("ethereum", gas);
    const signed: SignedTx = {
      ...(await signing.driver.sign({ label: "transfer", payload: { to: B, data: "0x", value: "1" } }, signing.driver.parseSecret(`0x${"0".repeat(63)}1`))),
      hash: HASH_A,
    };
    const { driver } = await driverWith("ethereum", {
      eth_getTransactionReceipt: () => rpcReceipt({ logs: [log(TOKEN, B, 1_234n), log(TOKEN, A, 77n), log(TOKEN, B, 6n), log(WETH, B, 999n)] }),
    });
    expect(await driver.getTxStatus(signed, { owner: B, asset: TOKEN })).toMatchObject({ state: "confirmed", amountOut: 1_240n });
    expect(await driver.getTxStatus(signed, { owner: A, asset: TOKEN })).toMatchObject({ amountOut: 77n });
  });
});
