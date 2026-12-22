import { decodeFunctionData, getAddress, pad, stringToHex, toHex, zeroAddress } from "viem";
import type { Abi, Hex } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SwapQuoteRequest } from "../../src/chains/types.ts";
import { erc20Abi, erc20Bytes32Abi, v2RouterAbi, v3FactoryAbi, v3QuoterAbi } from "../../src/chains/evm/abis.ts";
import { EVM_CHAIN_CONFIG } from "../../src/chains/evm/dexes.ts";
import type { V2Dex, V3Dex } from "../../src/chains/evm/dexes.ts";
import { EvmDriver, NoRouteError, NotTokenError } from "../../src/chains/evm/index.ts";
import { encodeV3Path } from "../../src/chains/evm/math.ts";
import { parseTxPayload } from "../../src/chains/evm/swap.ts";
import { fakeChain } from "./fake-chain.ts";
import type { FakeContract } from "./fake-chain.ts";
import { RpcError, rpcReceipt, startFakeRpc } from "./fake-rpc.ts";
import type { FakeRpc, RpcHandler } from "./fake-rpc.ts";
import { onFakeClock } from "./slow-rpc.ts";

/**
 * Quotes, token metadata and the deposit scan of the EVM driver, against an in-memory chain. The invariants under test:
 *
 * - The quote is the best output found, and its floor (minOut) is that output less the slippage, rounded down; the floor goes
 *   unchanged into the swap's calldata, which pays the recipient it was built for.
 * - A quote whose floor rounds down to zero never becomes a transaction; slippage outside [0, 9999] bps is refused.
 * - "No route" (NoRouteError) only when every route reverts; a node failure is passed on as itself.
 * - Price impact is measured against a small reference trade on the same route: a reference that reverts means unknown
 *   (null), a node failure on it fails the quote.
 * - A token's metadata never blocks a quote (labels fall back to the address); an address without decimals() is a
 *   NotTokenError; pre-standard bytes32 metadata is decoded; metadata is read once.
 * - The deposit scan works on RPCs that refuse unfiltered log queries (watched tokens), never counts an NFT transfer, our
 *   own swap output or a reverted coin transfer, and never gives a contract wallet a balance/nonce baseline.
 */

const cfg = EVM_CHAIN_CONFIG.ethereum;
const UNI_V3 = cfg.dexes.find((d): d is V3Dex => d.kind === "v3") as V3Dex;
const UNI_V2 = cfg.dexes.find((d): d is V2Dex => d.kind === "v2") as V2Dex;
const lower = (s: string) => s.toLowerCase();
const WETH = lower(cfg.wrappedNative.address);
const USDC = lower(cfg.stables[0]?.address ?? "");
const USDT = lower(cfg.stables[1]?.address ?? "");
const TOKEN = "0x3333333333333333333333333333333333333333";
const POOL = "0x00000000000000000000000000000000000000b1";
const WALLET = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf";
const RECIPIENT = "0x1111111111111111111111111111111111111111";
const SENDER = "0x2222222222222222222222222222222222222222";
const E18 = 10n ** 18n;
const uint = (n: bigint): Hex => pad(toHex(n), { size: 32 });
const topic = (address: string): Hex => pad(address as Hex, { size: 32 });

const servers: FakeRpc[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function driverWith(handlers: Record<string, RpcHandler>, options: { scanNative?: boolean } = {}) {
  const rpc = await startFakeRpc(handlers);
  servers.push(rpc);
  return { driver: new EvmDriver({ chain: "ethereum", rpcUrls: [rpc.url], confirmations: 3, ...options }), rpc };
}

/** Output of a pool for an input; throwing an RpcError from it makes the quote fail that way. */
type Pays = (amountIn: bigint) => bigint;

interface Market {
  /** Uniswap V3 pool WETH/TOKEN at the 0.3% tier. */
  v3?: Pays;
  /** Uniswap V2 pair WETH/TOKEN. */
  v2?: Pays;
  /** Gas the V3 quoter reports. */
  v3Gas?: bigint;
  /** The token's own contract (metadata), if it has one. */
  token?: FakeContract;
}

const revert = () => new RpcError("execution reverted", 3);
const isWethToken = (path: readonly string[]) => path.length === 2 && path.map(lower).sort().join() === [WETH, TOKEN].sort().join();

/** Only WETH/TOKEN has liquidity: every other route the driver tries reverts, as a missing pool or pair does on chain. */
function market(m: Market) {
  const contracts: Record<string, FakeContract> = {
    [UNI_V3.factory]: {
      abi: v3FactoryAbi as Abi,
      fns: { getPool: ([a, b, fee]) => (m.v3 && isWethToken([String(a), String(b)]) && Number(fee) === 3000 ? POOL : zeroAddress) },
    },
    [UNI_V3.quoter]: {
      abi: v3QuoterAbi as Abi,
      fns: {
        quoteExactInput: ([path, amountIn]) => {
          const wethToken: string[] = [encodeV3Path([WETH, TOKEN], [3000]), encodeV3Path([TOKEN, WETH], [3000])];
          if (!m.v3 || !wethToken.includes(lower(String(path)))) throw revert();
          return [m.v3(amountIn as bigint), [], [], m.v3Gas ?? 0n];
        },
      },
    },
    [UNI_V2.router]: {
      abi: v2RouterAbi as Abi,
      fns: {
        getAmountsOut: ([amountIn, path]) => {
          if (!m.v2 || !isWethToken(path as string[])) throw revert();
          return [amountIn as bigint, m.v2(amountIn as bigint)];
        },
      },
    },
  };
  if (m.token) contracts[TOKEN] = m.token;
  return fakeChain(contracts);
}

const erc20 = (fns: Record<string, () => unknown>): FakeContract => ({ abi: erc20Abi as Abi, fns });
const TOK = erc20({ symbol: () => "TOK", name: () => "Token", decimals: () => 18 });

/** A pool deep enough for small trades, 1% worse for 1 WETH: rate 2000 below 0.1 WETH, 1980 above. */
const deepPool: Pays = (x) => (x >= E18 / 10n ? x * 1980n : x * 2000n);

const buy = (over: Partial<SwapQuoteRequest> = {}): SwapQuoteRequest => ({
  assetIn: "native",
  assetOut: TOKEN,
  amountIn: E18,
  slippageBps: 50,
  wallet: WALLET,
  ...over,
});

describe("quote and its floor", () => {
  it("is the best output across the chain's DEXes, with minOut = output less the slippage, rounded down", async () => {
    const v2Better = await driverWith(market({ v3: deepPool, v2: (x) => x * 1990n, token: TOK }).handlers);
    const viaV2 = await v2Better.driver.quote(buy());
    expect(viaV2).toMatchObject({ dex: "uniswap-v2", assetIn: "native", assetOut: TOKEN, amountIn: E18, routeFeeBps: 30, expectedOut: 1990n * E18 });
    expect(viaV2.minOut).toBe((1990n * E18 * 9950n) / 10_000n);

    const v3Better = await driverWith(market({ v3: deepPool, v2: (x) => x * 1970n, token: TOK }).handlers);
    const viaV3 = await v3Better.driver.quote(buy({ slippageBps: 0 }));
    expect(viaV3).toMatchObject({ dex: "uniswap-v3", expectedOut: 1980n * E18, minOut: 1980n * E18, routeFeeBps: 30, route: "WETH → TOK (uniswap-v3 0.3%)" });
    expect(viaV3.payload).toEqual({ v: 1, kind: "v3", path: [WETH, TOKEN], fees: [3000], nativeIn: true, nativeOut: false });
  });

  it("compares routes by what is left after their network fee, when the caller prices it", async () => {
    // V3 pays 0.5% more but uses 200k gas more; the V2 hop is counted at 80k.
    const { driver } = await driverWith(market({ v3: (x) => x * 2010n, v3Gas: 280_000n, v2: (x) => x * 2000n, token: TOK }).handlers);
    expect((await driver.quote(buy())).dex).toBe("uniswap-v3");
    vi.spyOn(driver as unknown as { gasPriceNow: () => Promise<bigint | null> }, "gasPriceNow").mockResolvedValue(10n ** 9n);
    // At 1 gwei the difference is 0.0002 ETH: nothing on 1 ETH, 2% of a 0.01 ETH buy.
    expect((await driver.quote(buy({ outPerNative: 2_000 }))).dex).toBe("uniswap-v3");
    const small = await driver.quote(buy({ amountIn: E18 / 100n, outPerNative: 2_000 }));
    expect(small).toMatchObject({ dex: "uniswap-v2", expectedOut: 20n * E18, gasEstimate: 125_000n * 10n ** 9n });
  });

  it("leaves out a DEX that just failed, and has no route when none is left", async () => {
    const { driver } = await driverWith(market({ v3: deepPool, v2: (x) => x * 1990n, token: TOK }).handlers);
    expect((await driver.quote(buy({ excludeVenues: ["uniswap-v2"] }))).dex).toBe("uniswap-v3");
    await expect(driver.quote(buy({ excludeVenues: ["uniswap-v2", "uniswap-v3"] }))).rejects.toThrow(/left out/);
  });

  it("the floor goes unchanged into the swap's calldata, which pays the recipient it was built for", async () => {
    const { driver } = await driverWith(market({ v2: (x) => x * 1990n, token: TOK }).handlers);
    const quote = await driver.quote(buy({ slippageBps: 125 }));
    const [swap, ...rest] = await driver.buildSwap(quote, WALLET, RECIPIENT);
    expect(rest).toEqual([]);
    expect(swap?.recipient).toBe(RECIPIENT);
    const { to, value, data } = parseTxPayload(swap?.payload);
    expect(to).toBe(lower(UNI_V2.router));
    expect(value).toBe(E18);
    const decoded = decodeFunctionData({ abi: v2RouterAbi, data });
    expect(decoded.functionName).toBe("swapExactETHForTokensSupportingFeeOnTransferTokens");
    const [amountOutMin, path, payee] = decoded.args as unknown as [bigint, string[], string];
    expect(amountOutMin).toBe(quote.minOut);
    expect(path.map(lower)).toEqual([WETH, TOKEN]);
    expect(payee).toBe(getAddress(RECIPIENT));
  });

  it("a dust trade whose floor rounds down to zero is quoted, but never turned into a transaction", async () => {
    const { driver } = await driverWith(market({ v2: () => 1n, token: TOK }).handlers);
    const quote = await driver.quote(buy({ amountIn: 1000n, slippageBps: 100 }));
    expect(quote).toMatchObject({ expectedOut: 1n, minOut: 0n });
    await expect(driver.buildSwap(quote, WALLET, WALLET)).rejects.toThrow(/zero minimum output/);
  });

  it.each([10_000, -1, 1.5])("refuses slippage of %s bps instead of computing a floor from it", async (slippageBps) => {
    const { driver } = await driverWith(market({ v2: (x) => x * 1990n, token: TOK }).handlers);
    await expect(driver.quote(buy({ slippageBps }))).rejects.toThrow(/slippageBps/);
  });

  it("quotes towards the native coin through the wrapped coin and says the output is unwrapped", async () => {
    const { driver } = await driverWith(market({ v3: (x) => x / 2000n, token: TOK }).handlers);
    const quote = await driver.quote(buy({ assetIn: TOKEN, assetOut: "native", amountIn: 2000n * E18 }));
    expect(quote).toMatchObject({ assetIn: TOKEN, assetOut: "native", expectedOut: E18, route: "TOK → WETH (uniswap-v3 0.3%) → ETH" });
    expect(quote.payload).toMatchObject({ path: [TOKEN, WETH], nativeIn: false, nativeOut: true });
  });

  it("a token whose metadata can't be read still gets a quote: the label falls back to its shortened address", async () => {
    const { driver } = await driverWith(market({ v3: deepPool }).handlers); // no contract at TOKEN: decimals() fails
    expect((await driver.quote(buy())).route).toBe("WETH → 0x3333…3333 (uniswap-v3 0.3%)");
  });
});

describe("no route versus a failing node", () => {
  it("every route reverting (no pool, no pair) is NoRouteError", async () => {
    const { driver } = await driverWith(market({ token: TOK }).handlers);
    await expect(driver.quote(buy())).rejects.toBeInstanceOf(NoRouteError);
  });

  it("a node failure on the way is passed on as itself, not as 'no liquidity'", async () => {
    const down: Pays = () => {
      throw new RpcError("header not found");
    };
    const { driver } = await driverWith(market({ v3: down, v2: down, token: TOK }).handlers);
    const err = await driver.quote(buy()).catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(NoRouteError);
    expect(String((err as Error).message)).toMatch(/header not found/);
  });
});

describe("price impact", () => {
  const REF = E18 / 1000n; // the reference trade: 1/1000 of the input

  it("compares the trade with a 1/1000 reference trade on the same route", async () => {
    const { driver, rpc } = await driverWith(market({ v3: deepPool, token: TOK }).handlers);
    expect((await driver.quote(buy())).priceImpactBps).toBe(100); // 1980 vs 2000 per WETH
    const quoted = rpc.calls
      .filter((c) => c.method === "eth_call" && lower((c.params[0] as { to: string }).to) === lower(UNI_V3.quoter))
      .map((c) => decodeFunctionData({ abi: v3QuoterAbi, data: (c.params[0] as { data: Hex }).data }).args[1]);
    expect(quoted).toEqual([E18, REF]);
  });

  it("a reference trade that reverts leaves the impact unknown (null), the quote stands", async () => {
    const { driver } = await driverWith(
      market({
        v3: (x) => {
          if (x === REF) throw revert();
          return x * 1980n;
        },
        token: TOK,
      }).handlers,
    );
    expect(await driver.quote(buy())).toMatchObject({ expectedOut: 1980n * E18, priceImpactBps: null });
  });

  it("a node failure on the reference trade fails the quote instead of hiding the impact", async () => {
    const { driver } = await driverWith(
      market({
        v3: (x) => {
          if (x === REF) throw new RpcError("header not found");
          return x * 1980n;
        },
        token: TOK,
      }).handlers,
    );
    await expect(driver.quote(buy())).rejects.toThrow(/header not found/);
  });

  it("a node's -32603 internal error on the reference trade fails the quote too", async () => {
    const { driver } = await driverWith(
      market({
        v3: (x) => {
          if (x === REF) throw new RpcError("internal error", -32603);
          return x * 1980n;
        },
        token: TOK,
      }).handlers,
    );
    await expect(onFakeClock(() => driver.quote(buy()))).rejects.toThrow(/internal error/);
  });
});

describe("token metadata", () => {
  it("reads symbol, name and decimals once, then serves them from memory", async () => {
    const { driver, rpc } = await driverWith(market({ token: erc20({ symbol: () => "TOK", name: () => "Token", decimals: () => 6 }) }).handlers);
    const meta = { address: TOKEN, symbol: "TOK", name: "Token", decimals: 6 };
    expect(await driver.getTokenMeta(getAddress(TOKEN))).toEqual(meta);
    const reads = rpc.calls.length;
    expect(await driver.getTokenMeta(TOKEN)).toEqual(meta);
    expect(rpc.calls.length).toBe(reads);
  });

  it("decodes pre-standard tokens that return bytes32 symbol and name (MKR)", async () => {
    const mkr: FakeContract = {
      abi: [...erc20Bytes32Abi, ...erc20Abi.filter((f) => f.name === "decimals")] as Abi,
      fns: { symbol: () => stringToHex("MKR", { size: 32 }), name: () => stringToHex("Maker", { size: 32 }), decimals: () => 18 },
    };
    const { driver } = await driverWith(market({ token: mkr }).handlers);
    expect(await driver.getTokenMeta(TOKEN)).toMatchObject({ symbol: "MKR", name: "Maker", decimals: 18 });
  });

  it("a token without symbol() and name() is still a token, labelled as unknown", async () => {
    const { driver } = await driverWith(market({ token: erc20({ decimals: () => 8 }) }).handlers);
    expect(await driver.getTokenMeta(TOKEN)).toEqual({ address: TOKEN, symbol: "UNKNOWN", name: "Unknown token", decimals: 8 });
  });

  it("an address without decimals() is NotTokenError, whether it has no code or another contract", async () => {
    const noCode = await driverWith(market({}).handlers);
    await expect(noCode.driver.getTokenMeta(TOKEN)).rejects.toBeInstanceOf(NotTokenError);
    const notAToken = await driverWith(market({ token: erc20({ symbol: () => "LP", name: () => "Not a token" }) }).handlers);
    await expect(notAToken.driver.getTokenMeta(TOKEN)).rejects.toBeInstanceOf(NotTokenError);
  });

  it("the native coin needs no RPC", async () => {
    const { driver, rpc } = await driverWith({});
    expect(await driver.getTokenMeta("native")).toEqual({ address: "native", symbol: "ETH", name: "ETH", decimals: 18 });
    expect(rpc.calls).toEqual([]);
  });

  it("token analysis flags an address without code, and a contract without decimals() as not an ERC-20", async () => {
    const noCode = await driverWith(market({}).handlers);
    expect(await noCode.driver.analyzeToken(TOKEN)).toEqual([expect.objectContaining({ code: "no-code", severity: "danger" })]);

    const chain = market({ token: erc20({ symbol: () => "LP" }) });
    const contract = await driverWith({ ...chain.handlers, eth_getStorageAt: () => uint(0n) });
    const flags = await contract.driver.analyzeToken(TOKEN);
    expect(flags).toContainEqual(expect.objectContaining({ code: "not-erc20", severity: "danger" }));
  });
});

describe("deposit scan through the driver", () => {
  const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const hash = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
  const rpcLog = (token: string, topics: Hex[], data: Hex, txHash: Hex, logIndex = 0) => ({
    address: token,
    topics,
    data,
    blockNumber: "0x65",
    transactionHash: txHash,
    transactionIndex: "0x0",
    blockHash: `0x${"b".repeat(64)}`,
    logIndex: toHex(logIndex),
    removed: false,
  });
  const erc20Log = (token: string, from: string, amount: bigint, txHash: Hex, logIndex = 0) =>
    rpcLog(token, [TRANSFER, topic(from), topic(WALLET)], uint(amount), txHash, logIndex);
  const rpcTx = (txHash: Hex, from: string, to: string | null, value = 0n) => ({
    hash: txHash,
    nonce: "0x1",
    blockHash: `0x${"b".repeat(64)}`,
    blockNumber: "0x65",
    transactionIndex: "0x0",
    from,
    to,
    value: toHex(value),
    gas: "0x5208",
    gasPrice: "0x3b9aca00",
    input: "0x",
    type: "0x0",
    v: "0x25",
    r: `0x${"1".repeat(64)}`,
    s: `0x${"2".repeat(64)}`,
  });
  const rpcBlock = (number: bigint, transactions: unknown[] = []) => ({
    number: toHex(number),
    hash: `0x${number.toString(16).padStart(64, "c")}`,
    parentHash: `0x${"d".repeat(64)}`,
    timestamp: toHex(1_800_000_000n + number),
    gasLimit: "0x1c9c380",
    gasUsed: "0x0",
    baseFeePerGas: "0x3b9aca00",
    miner: zeroAddress,
    transactions,
  });

  it("an RPC that refuses unfiltered log queries still yields deposits of the watched tokens, and is asked filtered from then on", async () => {
    const SELF_SWAP = hash(2);
    const { driver, rpc } = await driverWith(
      {
        eth_blockNumber: () => "0x66",
        eth_getLogs: ([filter]) => {
          if ((filter as { address?: unknown }).address === undefined) throw new RpcError("eth_getLogs needs an address filter", -32602);
          if (BigInt((filter as { fromBlock: Hex }).fromBlock) > 101n) return []; // the logs below are of block 101
          return [
            erc20Log(TOKEN, SENDER, 500n, hash(1)),
            erc20Log(TOKEN, SENDER, 400n, SELF_SWAP, 1), // our own swap's output: not a deposit
            rpcLog(TOKEN, [TRANSFER, topic(SENDER), topic(WALLET), uint(77n)], "0x", hash(3), 2), // ERC-721 token id 77
          ];
        },
        eth_getTransactionByHash: ([h]) => (h === SELF_SWAP ? rpcTx(SELF_SWAP, WALLET, lower(UNI_V2.router)) : rpcTx(h as Hex, SENDER, TOKEN)),
        eth_getBlockByNumber: ([n]) => rpcBlock(BigInt(n as string)),
      },
      { scanNative: false },
    );
    driver.setWatchedTokens(["native", "not-an-address", getAddress(TOKEN), getAddress(USDC)]);

    const { deposits, cursor } = await driver.scanDeposits(WALLET, "100", 101n);
    expect(cursor).toBe("101");
    expect(deposits).toEqual([{ txHash: hash(1), logIndex: 0, asset: TOKEN, amount: 500n, from: SENDER, height: 101n, timestamp: 1_800_000_101_000 }]);

    const logQueries = () => rpc.calls.filter((c) => c.method === "eth_getLogs").map((c) => (c.params[0] as { address?: string[] }).address);
    expect(logQueries()).toEqual([undefined, [WETH, USDC, USDT, TOKEN]]);
    await driver.scanDeposits(WALLET, "101", 102n);
    expect(logQueries().slice(2)).toEqual([[WETH, USDC, USDT, TOKEN]]); // no second unfiltered attempt
  });

  it("a coin transfer to the wallet counts only once its transaction succeeded; the new cursor carries a balance/nonce probe", async () => {
    const { driver } = await driverWith({
      eth_blockNumber: () => "0x66",
      eth_getLogs: () => [],
      eth_getBlockByNumber: ([n]) => {
        const height = BigInt(n as string);
        if (height === 101n) return rpcBlock(height, [rpcTx(hash(11), SENDER, WALLET, E18)]);
        return rpcBlock(height, [rpcTx(hash(12), SENDER, WALLET, E18 / 2n), rpcTx(hash(13), SENDER, RECIPIENT, 7n)]);
      },
      eth_getTransactionReceipt: ([h]) => rpcReceipt({ transactionHash: h, status: h === hash(12) ? "0x0" : "0x1" }),
      eth_getBalance: () => toHex(3n * E18),
      eth_getTransactionCount: () => "0x4",
      eth_getCode: () => "0x",
    });
    const result = await driver.scanDeposits(WALLET, "100", 102n);
    expect(result.deposits).toEqual([
      { txHash: hash(11), logIndex: -1, asset: "native", amount: E18, from: SENDER, height: 101n, timestamp: 1_800_000_101_000 },
    ]);
    expect(result.cursor).toBe("102");
    expect(result.probe).toBe(`102:${3n * E18}:4`);
  });

  describe("the transfers of one transaction, read by its hash", () => {
    const at = (cursor: string, probe: string | null = null) => ({ cursor, probe });
    const PAYOUT = hash(0xab);
    const receiptOf = (over: Record<string, unknown> = {}) => ({
      eth_getBlockByNumber: ([n]: unknown[]) => rpcBlock(BigInt(n as string)),
      eth_getTransactionReceipt: () =>
        rpcReceipt({
          transactionHash: PAYOUT,
          blockNumber: "0x65",
          logs: [
            rpcLog(TOKEN, [TRANSFER, topic(SENDER), topic(RECIPIENT)], uint(900n), PAYOUT, 1), // to someone else
            erc20Log(TOKEN, SENDER, 500n, PAYOUT, 2),
            erc20Log(TOKEN, SENDER, 0n, PAYOUT, 3), // nothing moved
            rpcLog(TOKEN, [TRANSFER, topic(SENDER), topic(WALLET), uint(77n)], "0x", PAYOUT, 4), // ERC-721 token id 77
            rpcLog(TOKEN, [hash(0xdead), topic(SENDER), topic(WALLET)], uint(700n), PAYOUT, 5), // another event of the same shape
            erc20Log(USDC, RECIPIENT, 6n, PAYOUT, 6),
          ],
          ...over,
        }),
    });

    it("are those of fungible tokens to the wallet, as the scan would have recorded them", async () => {
      const { driver } = await driverWith(receiptOf());
      expect(await driver.getTokenTransfersTo(WALLET, PAYOUT, at("101"))).toEqual([
        { txHash: PAYOUT, logIndex: 2, asset: lower(TOKEN), amount: 500n, from: SENDER, height: 101n, timestamp: 1_800_000_101_000 },
        { txHash: PAYOUT, logIndex: 6, asset: lower(USDC), amount: 6n, from: RECIPIENT, height: 101n, timestamp: 1_800_000_101_000 },
      ]);
    });

    it("are left to the scan while it has not come to their block, by its token logs and not its cursor", async () => {
      const { driver } = await driverWith(receiptOf());
      expect(await driver.getTokenTransfersTo(WALLET, PAYOUT, at("100"))).toEqual([]);
      expect(await driver.getTokenTransfersTo(WALLET, PAYOUT, at("50", "contract|tokens:101"))).toHaveLength(2);
    });

    it("are none for a reverted, an unknown or an unrelated transaction, and a node that fails is not taken for that", async () => {
      const none = async (handlers: Record<string, RpcHandler>) => (await driverWith(handlers)).driver.getTokenTransfersTo(WALLET, PAYOUT, at("101"));
      expect(await none(receiptOf({ status: "0x0" }))).toEqual([]);
      expect(await none({ eth_getTransactionReceipt: () => null })).toEqual([]);
      expect(await none(receiptOf({ logs: [] }))).toEqual([]);
      const failing = () => {
        throw new RpcError("upstream is overloaded", -32603);
      };
      await expect(none({ eth_getTransactionReceipt: failing })).rejects.toThrow(/overloaded/);
    });
  });

  it("a wallet with code (a vault) gets the contract marker, never a balance/nonce baseline", async () => {
    const state = (code: Hex) => ({ eth_getBalance: () => toHex(E18), eth_getTransactionCount: () => "0x0", eth_getCode: () => code });
    const plain = await driverWith(state("0x"));
    expect(await plain.driver.scanDeposits(WALLET, null, 100n)).toEqual({ deposits: [], cursor: "100", probe: `100:${E18}:0` });
    const vault = await driverWith(state("0x6080604052"));
    expect(await vault.driver.scanDeposits(WALLET, null, 100n)).toEqual({ deposits: [], cursor: "100", probe: "contract" });
  });
});
