import { decodeFunctionData, encodeErrorResult, zeroAddress } from "viem";
import type { Abi, Hex } from "viem";
import { afterEach, describe, expect, it } from "vitest";
import type { PreparedTx, SwapQuoteRequest } from "../../src/chains/types.ts";
import { erc20Abi, v2RouterAbi, v3FactoryAbi, v3QuoterAbi } from "../../src/chains/evm/abis.ts";
import { createEvmClient } from "../../src/chains/evm/client.ts";
import { EVM_CHAIN_CONFIG } from "../../src/chains/evm/dexes.ts";
import type { V2Dex, V3Dex } from "../../src/chains/evm/dexes.ts";
import { errorText, isExecutionFailure, slippageRevert } from "../../src/chains/evm/errors.ts";
import { EvmDriver, NoRouteError } from "../../src/chains/evm/index.ts";
import { encodeV3Path } from "../../src/chains/evm/math.ts";
import { fakeChain } from "./fake-chain.ts";
import { HttpFailure, RpcError, startFakeRpc } from "./fake-rpc.ts";
import type { FakeRpc, RpcHandler } from "./fake-rpc.ts";
import { onFakeClock } from "./slow-rpc.ts";

/**
 * A failing node versus a call that ran and failed (issue #7), over the answers providers give, each one turned into an
 * error by viem itself from the raw JSON-RPC or HTTP answer. The invariants under test:
 *
 * - An outage is never an execution failure, whichever viem call meets it: an internal error (-32603) without revert data
 *   or a revert message, a timeout, an HTTP 5xx or 429, "header not found", "missing trie node", a failed request, a
 *   reset connection. The quote fails with it (never a null price impact, never NoRouteError) and simulate throws it
 *   (never ok:false), so the engine retries later instead of switching a guard off or refusing the trade.
 * - A call that ran and failed stays one: revert bytes (also inside a provider's { data } wrapper), a node message that
 *   says it reverted (code 3, -32000 or -32603), no funds, out of gas, an invalid opcode, a read that returned no data.
 *   A reference trade failing that way leaves the impact unknown, every route failing that way is NoRouteError, and
 *   simulate answers ok:false.
 */

const cfg = EVM_CHAIN_CONFIG.ethereum;
const UNI_V3 = cfg.dexes.find((d): d is V3Dex => d.kind === "v3") as V3Dex;
const UNI_V2 = cfg.dexes.find((d): d is V2Dex => d.kind === "v2") as V2Dex;
const lower = (s: string) => s.toLowerCase();
const WETH = lower(cfg.wrappedNative.address);
const TOKEN = "0x3333333333333333333333333333333333333333";
const POOL = "0x00000000000000000000000000000000000000b1";
const WALLET = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf";
const E18 = 10n ** 18n;
const REF = E18 / 1000n; // the price-impact reference trade: 1/1000 of the input

const errorAbi = [{ type: "error", name: "Error", inputs: [{ type: "string", name: "message" }] }] as const;
const STF = encodeErrorResult({ abi: errorAbi, errorName: "Error", args: ["STF"] });

/** How the node answers an eth_call: by throwing (a JSON-RPC error, an HTTP failure) or with a raw result. */
type Answer = () => unknown;
const rpc =
  (code: number, message: string, data?: unknown): Answer =>
  () => {
    throw new RpcError(message, code, data);
  };
const http =
  (failure: HttpFailure["failure"]): Answer =>
  () => {
    throw new HttpFailure(failure);
  };
const rpcBody = (code: number, message: string, data?: Hex) => ({ jsonrpc: "2.0", id: 1, error: { code, message, data } });

/** Outages, with a piece of the text the error must carry (it is this error that comes back, not another one). */
const OUTAGES: [string, Answer, string][] = [
  ["-32603 internal error, no data (issue #7)", rpc(-32603, "internal error"), "internal error"],
  ["-32603 from a wallet provider, without revert data", rpc(-32603, "Internal JSON-RPC error.", { code: -32603, message: "upstream" }), "internal json-rpc"],
  ["-32603 from a gateway whose upstream request failed", rpc(-32603, "Request failed with status code 502"), "status code 502"],
  ["-32000 header not found", rpc(-32000, "header not found"), "header not found"],
  ["-32000 missing trie node", rpc(-32000, "missing trie node 5b6f0e1c (path ) state is not available"), "missing trie node"],
  ["HTTP 500 with a text body", http({ status: 500, body: "Internal Server Error" }), "internal server error"],
  ["HTTP 503 even when its JSON-RPC body is a revert with data", http({ status: 503, body: rpcBody(3, "execution reverted: STF", STF) }), "execution reverted"],
  ["HTTP 429 rate limit", http({ status: 429, body: rpcBody(429, "Too Many Requests") }), "too many requests"],
  ["a reset connection (fetch failed)", http("reset"), "fetch failed"],
  ["no answer (timeout)", http("silence"), "took too long"],
];

/** Calls that ran and failed; every viem call (contract read or raw call, gas estimate) meets them. */
const FAILURES: [string, Answer][] = [
  ["code 3 with Error(string) data (geth, erigon, anvil)", rpc(3, "execution reverted: STF", STF)],
  ["code 3 with empty revert data", rpc(3, "execution reverted", "0x")],
  ["-32000 execution reverted, no data (geth before code 3 for every revert)", rpc(-32000, "execution reverted")],
  ["-32000 Execution reverted with data", rpc(-32000, "Execution reverted", STF)],
  [
    "-32603 with the revert in its message and { data } (Hardhat)",
    rpc(-32603, "Error: VM Exception while processing transaction: reverted with reason string 'STF'", { message: "reverted", data: STF }),
  ],
  [
    "-32603 reverted without a reason string (Hardhat)",
    rpc(-32603, "Error: Transaction reverted without a reason string", { message: "reverted", data: "0x" }),
  ],
  [
    "-32603 wrapping a code 3 revert with its data (MetaMask over Infura)",
    rpc(-32603, "Internal JSON-RPC error.", { code: 3, message: "execution reverted: STF", data: STF }),
  ],
  ["-32603 that says execution reverted, no data", rpc(-32603, "execution reverted")],
  ["-32603 carrying revert data, whatever its message", rpc(-32603, "internal error", STF)],
  ["-32000 insufficient funds", rpc(-32000, "insufficient funds for gas * price + value: balance 0, tx cost 1")],
  ["-32000 gas required exceeds allowance", rpc(-32000, "gas required exceeds allowance (30000000)")],
  ["-32000 out of gas", rpc(-32000, "out of gas")],
  ["-32000 invalid opcode", rpc(-32000, "invalid opcode: INVALID")],
];

/** A contract read answered "0x": no contract at the address. A raw call has nothing to decode, so this is for reads only. */
const NO_DATA: Answer = () => "0x";

const servers: FakeRpc[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function node(handlers: Record<string, RpcHandler>) {
  const rpcNode = await startFakeRpc(handlers);
  servers.push(rpcNode);
  return rpcNode.url;
}

const driverOn = async (handlers: Record<string, RpcHandler>) => new EvmDriver({ chain: "ethereum", rpcUrls: [await node(handlers)], confirmations: 3 });

/** The error `work` fails with (on a fake clock, so viem's timeouts and retries take no time); a success fails the test. */
const failureOf = (work: () => Promise<unknown>): Promise<unknown> =>
  onFakeClock(work).then(
    () => {
      throw new Error("expected a failure, but it succeeded");
    },
    (err: unknown) => err,
  );

describe("isExecutionFailure on the errors viem builds from each answer", () => {
  const OTHER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const clientAnswering = async (answer: Answer) => createEvmClient("ethereum", [await node({ eth_call: answer, eth_estimateGas: answer })]);
  /** Contract reads (V2 quotes, token and vault reads), a simulated write (V3 quotes), a raw call and a gas estimate (simulate, sign). */
  const reads = (client: ReturnType<typeof createEvmClient>) => [
    () => client.readContract({ address: OTHER, abi: erc20Abi, functionName: "decimals" }),
    () => client.simulateContract({ address: OTHER, abi: v3QuoterAbi, functionName: "quoteExactInput", args: ["0x", 1n] }),
  ];
  const txs = (client: ReturnType<typeof createEvmClient>) => [
    () => client.call({ to: OTHER, data: "0x" }),
    () => client.estimateGas({ account: WALLET, to: OTHER, data: "0x" }),
  ];
  /** One call after another: each runs on its own fake clock, and two fake clocks at once would stop each other's. */
  const failuresOf = async (calls: (() => Promise<unknown>)[]) => {
    const errors: unknown[] = [];
    for (const work of calls) errors.push(await failureOf(work));
    return errors;
  };

  it.each(OUTAGES)("%s: an outage, whichever call met it", async (_name, answer) => {
    const client = await clientAnswering(answer);
    const errors = await failuresOf([...reads(client), ...txs(client)]);
    expect(errors.map(isExecutionFailure)).toEqual([false, false, false, false]);
  });

  it.each([429, 500, 502, 504])("an HTTP %i is an outage even when its JSON-RPC body is a revert with data", async (status) => {
    const client = await clientAnswering(http({ status, body: rpcBody(3, "execution reverted: STF", STF) }));
    const errors = await failuresOf([...reads(client), ...txs(client)]);
    expect(errors.map(isExecutionFailure)).toEqual([false, false, false, false]);
  });

  it.each(FAILURES)("%s: an execution failure, whichever call met it", async (_name, answer) => {
    const client = await clientAnswering(answer);
    const errors = await failuresOf([...reads(client), ...txs(client)]);
    expect(errors.map(isExecutionFailure)).toEqual([true, true, true, true]);
  });

  it("a contract read that returned no data is an execution failure", async () => {
    const errors = await failuresOf(reads(await clientAnswering(NO_DATA)));
    expect(errors.map(isExecutionFailure)).toEqual([true, true]);
  });
});

describe("quote", () => {
  const ROUTE = encodeV3Path([WETH, TOKEN], [3000]);
  const isWethToken = (a: unknown, b: unknown) => [lower(String(a)), lower(String(b))].sort().join() === [WETH, TOKEN].sort().join();
  const revert = () => new RpcError("execution reverted", 3);

  /**
   * WETH/TOKEN has a Uniswap V3 pool paying 1980 per WETH; every other route reverts, as a missing pool or pair does on chain.
   * The node answers the pool's quotes of an amount `hit` picks with `answer` instead.
   */
  function market(answer: Answer, hit: (amountIn: bigint) => boolean): Record<string, RpcHandler> {
    const chain = fakeChain({
      [UNI_V3.factory]: { abi: v3FactoryAbi as Abi, fns: { getPool: ([a, b, fee]) => (isWethToken(a, b) && Number(fee) === 3000 ? POOL : zeroAddress) } },
      [UNI_V3.quoter]: {
        abi: v3QuoterAbi as Abi,
        fns: {
          quoteExactInput: ([path, amountIn]) => {
            if (lower(String(path)) !== ROUTE) throw revert();
            return [(amountIn as bigint) * 1980n, [], [], 0n];
          },
        },
      },
      [UNI_V2.router]: {
        abi: v2RouterAbi as Abi,
        fns: {
          getAmountsOut: () => {
            throw revert();
          },
        },
      },
    });
    const call = chain.handlers.eth_call as RpcHandler;
    return {
      ...chain.handlers,
      eth_call: (params) => {
        const { to, data } = params[0] as { to: string; data: Hex };
        if (lower(to) === lower(UNI_V3.quoter)) {
          const [path, amountIn] = decodeFunctionData({ abi: v3QuoterAbi, data }).args;
          if (lower(path) === ROUTE && hit(amountIn)) return answer();
        }
        return call(params);
      },
    };
  }

  const buy: SwapQuoteRequest = { assetIn: "native", assetOut: TOKEN, amountIn: E18, slippageBps: 50, wallet: WALLET };
  const onReference = (amountIn: bigint) => amountIn === REF;
  const onEveryAmount = () => true;

  it.each(OUTAGES)(
    "%s fails the quote with itself: on the reference trade (no null impact), on the only route (no NoRouteError)",
    async (_name, answer, says) => {
      for (const hit of [onReference, onEveryAmount]) {
        const driver = await driverOn(market(answer, hit));
        const err = await failureOf(() => driver.quote(buy));
        expect(err).not.toBeInstanceOf(NoRouteError);
        expect(errorText(err)).toContain(says);
      }
    },
  );

  it.each([...FAILURES, ["a read that returned no data", NO_DATA] as [string, Answer]])(
    "%s: on the reference trade the impact is unknown (null), on the only route it is NoRouteError",
    async (_name, answer) => {
      const reference = await driverOn(market(answer, onReference));
      expect(await onFakeClock(() => reference.quote(buy))).toMatchObject({ expectedOut: 1980n * E18, priceImpactBps: null });
      const route = await driverOn(market(answer, onEveryAmount));
      expect(await failureOf(() => route.quote(buy))).toBeInstanceOf(NoRouteError);
    },
  );
});

describe("simulate", () => {
  const transfer: PreparedTx = { label: "transfer", payload: { to: TOKEN, data: "0x", value: "1" } };

  it.each(OUTAGES)("%s is thrown (retry later), never reported as a failed simulation", async (_name, answer, says) => {
    const driver = await driverOn({ eth_call: answer });
    expect(errorText(await failureOf(() => driver.simulate(transfer, WALLET)))).toContain(says);
  });

  it.each(FAILURES)("%s is a failed simulation (ok:false)", async (_name, answer) => {
    const driver = await driverOn({ eth_call: answer });
    expect(await onFakeClock(() => driver.simulate(transfer, WALLET))).toMatchObject({ ok: false, fee: null });
  });
});

describe("slippageRevert", () => {
  it.each(["Too little received", "UniswapV2Router: INSUFFICIENT_OUTPUT_AMOUNT", "V3TooLittleReceived()", "Return amount is not enough"])(
    "reads %s as the price having moved",
    (reason) => expect(slippageRevert(reason)?.kind).toBe("slippage"),
  );
  it.each(["STF", "TRANSFER_FROM_FAILED", "execution reverted", null])("never %s", (reason) => expect(slippageRevert(reason)).toBeUndefined());
});
