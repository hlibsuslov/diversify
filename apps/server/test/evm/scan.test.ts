import { describe, expect, it } from "vitest";
import { LogsGoneError } from "../../src/chains/evm/logs.ts";
import { scanDeposits, tokensReadTo } from "../../src/chains/evm/scan.ts";
import type { ScanLog, ScanOptions, ScanSource, ScanTx } from "../../src/chains/evm/scan.ts";
import { mapLimit } from "../../src/chains/evm/util.ts";

const WALLET = "0xAaaAaAAaaaAAaAaAaaAaAaAAaaAAaaaaAAAAaaaa";
const w = WALLET.toLowerCase();
const OTHER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const PAIR = "0xcccccccccccccccccccccccccccccccccccccccc";
const TOKEN_A = "0x1111111111111111111111111111111111111111";
const TOKEN_B = "0x2222222222222222222222222222222222222222";
const MIXED_TOKEN = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";
const OPERATOR = "0xdddddddddddddddddddddddddddddddddddddddd";
const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

interface FakeChain {
  logs: ScanLog[];
  blocks: Map<bigint, ScanTx[]>;
  senders: Map<string, string>;
  /** Transaction recipients; a transfer's transaction goes to its token contract unless set here. */
  targets: Map<string, string>;
  failed: Set<string>;
}

function fakeSource(chain: FakeChain) {
  const calls = { logs: [] as [bigint, bigint][], blocks: [] as bigint[], sender: [] as string[], receipt: [] as string[] };
  const source: ScanSource = {
    async getTransferLogs(wallet, fromBlock, toBlock) {
      calls.logs.push([fromBlock, toBlock]);
      return chain.logs.filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock && wallet === wallet.toLowerCase());
    },
    async getBlockWithTxs(blockNumber) {
      calls.blocks.push(blockNumber);
      return { timestamp: 1_700_000_000n + blockNumber, transactions: chain.blocks.get(blockNumber) ?? [] };
    },
    async getBlockTimestamp(blockNumber) {
      return 1_700_000_000n + blockNumber;
    },
    async getTx(h) {
      calls.sender.push(h);
      const sender = chain.senders.get(h);
      if (!sender) throw new Error(`unknown tx ${h}`);
      return { from: sender, to: chain.targets.get(h) ?? TOKEN_A };
    },
    async getTxSucceeded(h) {
      calls.receipt.push(h);
      return !chain.failed.has(h);
    },
  };
  return { source, calls };
}

const emptyChain = (): FakeChain => ({ logs: [], blocks: new Map(), senders: new Map(), targets: new Map(), failed: new Set() });
const options = (overrides: Partial<ScanOptions> = {}): ScanOptions => ({
  scanNative: true,
  maxLogBlocks: 2000,
  maxNativeBlocks: 300,
  ...overrides,
});

describe("scanDeposits: cursor handling", () => {
  it("null cursor starts at the target height with no history and no RPC reads", async () => {
    const { source, calls } = fakeSource(emptyChain());
    const result = await scanDeposits(source, options(), WALLET, null, 500n);
    expect(result).toEqual({ deposits: [], cursor: "500" });
    expect(calls.logs).toHaveLength(0);
    expect(calls.blocks).toHaveLength(0);
  });

  it("returns the same cursor when there is nothing new", async () => {
    const { source, calls } = fakeSource(emptyChain());
    expect(await scanDeposits(source, options(), WALLET, "500", 500n)).toEqual({ deposits: [], cursor: "500" });
    expect(await scanDeposits(source, options(), WALLET, "501", 500n)).toEqual({ deposits: [], cursor: "501" });
    expect(calls.logs).toHaveLength(0);
  });

  it("scans (cursor, toHeight] and moves the cursor to toHeight", async () => {
    const { source, calls } = fakeSource(emptyChain());
    const result = await scanDeposits(source, options(), WALLET, "100", 105n);
    expect(result.cursor).toBe("105");
    expect(calls.logs).toEqual([[101n, 105n]]);
    expect(calls.blocks).toEqual([101n, 102n, 103n, 104n, 105n]);
  });

  it("caps native scanning at maxNativeBlocks and returns a partial cursor", async () => {
    const { source, calls } = fakeSource(emptyChain());
    const result = await scanDeposits(source, options({ maxNativeBlocks: 3 }), WALLET, "100", 110n);
    expect(result.cursor).toBe("103");
    expect([...calls.blocks].sort()).toEqual([101n, 102n, 103n]);
    expect(calls.logs).toEqual([[101n, 103n]]);
  });

  it("splits token log queries into maxLogBlocks chunks", async () => {
    const { source, calls } = fakeSource(emptyChain());
    const result = await scanDeposits(source, options({ scanNative: false, maxLogBlocks: 5 }), WALLET, "0", 12n);
    expect(calls.logs).toEqual([
      [1n, 5n],
      [6n, 10n],
      [11n, 12n],
    ]);
    expect(calls.blocks).toHaveLength(0);
    expect(result.cursor).toBe("12");
  });

  it("without native scanning a single call still stops after a bounded number of log requests", async () => {
    const { source, calls } = fakeSource(emptyChain());
    const result = await scanDeposits(source, options({ scanNative: false, maxLogBlocks: 5 }), WALLET, "0", 100_000n);
    expect(calls.logs).toHaveLength(50);
    expect(result.cursor).toBe("250");
  });

  it("rejects a corrupted cursor", async () => {
    const { source } = fakeSource(emptyChain());
    await expect(scanDeposits(source, options(), WALLET, "abc", 10n)).rejects.toThrow(/cursor/);
  });
});

describe("scanDeposits: token deposits", () => {
  it("reports incoming transfers with deterministic ids and lowercase addresses", async () => {
    const chain = emptyChain();
    chain.logs.push({ token: MIXED_TOKEN, txHash: hash(1), logIndex: 7, blockNumber: 103n, from: OTHER, amount: 500n });
    chain.senders.set(hash(1), OTHER);
    const { source } = fakeSource(chain);

    const first = await scanDeposits(source, options(), WALLET, "100", 110n);
    const again = await scanDeposits(source, options(), WALLET, "100", 110n);
    expect(first.deposits).toEqual([
      {
        txHash: hash(1),
        logIndex: 7,
        asset: MIXED_TOKEN.toLowerCase(),
        amount: 500n,
        from: OTHER,
        height: 103n,
        timestamp: (1_700_000_000 + 103) * 1000,
      },
    ]);
    expect(again.deposits).toEqual(first.deposits);
  });

  it("CRITICAL: ignores transfers produced by the wallet's own transactions (our swaps)", async () => {
    const chain = emptyChain();
    // Our swap: the pair sends the bought token to the wallet inside a tx sent by the wallet.
    chain.logs.push({ token: TOKEN_A, txHash: hash(10), logIndex: 3, blockNumber: 101n, from: PAIR, amount: 999n });
    chain.senders.set(hash(10), w);
    // A real deposit from someone else, same block.
    chain.logs.push({ token: TOKEN_B, txHash: hash(11), logIndex: 4, blockNumber: 101n, from: OTHER, amount: 42n });
    chain.senders.set(hash(11), OTHER);
    const { source } = fakeSource(chain);

    const result = await scanDeposits(source, options(), WALLET, "100", 101n);
    expect(result.deposits.map((d) => d.txHash)).toEqual([hash(11)]);
  });

  it("also ignores the sender check case-insensitively and wallet-to-wallet transfers", async () => {
    const chain = emptyChain();
    chain.logs.push({ token: TOKEN_A, txHash: hash(20), logIndex: 0, blockNumber: 101n, from: PAIR, amount: 1n });
    chain.senders.set(hash(20), WALLET); // checksummed-looking mixed case
    chain.logs.push({ token: TOKEN_A, txHash: hash(21), logIndex: 0, blockNumber: 101n, from: w, amount: 1n });
    chain.senders.set(hash(21), OTHER);
    const { source } = fakeSource(chain);

    expect((await scanDeposits(source, options(), WALLET, "100", 101n)).deposits).toEqual([]);
  });

  it("looks each transaction up once even when it carries several transfers", async () => {
    const chain = emptyChain();
    chain.logs.push({ token: TOKEN_A, txHash: hash(30), logIndex: 1, blockNumber: 101n, from: OTHER, amount: 1n });
    chain.logs.push({ token: TOKEN_B, txHash: hash(30), logIndex: 2, blockNumber: 101n, from: OTHER, amount: 2n });
    chain.senders.set(hash(30), OTHER);
    const { source, calls } = fakeSource(chain);

    const result = await scanDeposits(source, options(), WALLET, "100", 101n);
    expect(result.deposits.map((d) => d.logIndex)).toEqual([1, 2]);
    expect(calls.sender).toEqual([hash(30)]);
  });

  it("skips zero-amount transfers", async () => {
    const chain = emptyChain();
    chain.logs.push({ token: TOKEN_A, txHash: hash(40), logIndex: 0, blockNumber: 101n, from: OTHER, amount: 0n });
    chain.senders.set(hash(40), OTHER);
    const { source } = fakeSource(chain);
    expect((await scanDeposits(source, options(), WALLET, "100", 101n)).deposits).toEqual([]);
  });
});

describe("scanDeposits: native deposits", () => {
  const tx = (n: number, from: string, to: string | null, value: bigint): ScanTx => ({ hash: hash(n), from, to, value });

  it("detects incoming native transfers with logIndex -1 and the block timestamp", async () => {
    const chain = emptyChain();
    chain.blocks.set(102n, [tx(50, OTHER.toUpperCase().replace("0X", "0x"), WALLET, 10n ** 18n)]);
    const { source } = fakeSource(chain);

    const { deposits } = await scanDeposits(source, options(), WALLET, "100", 103n);
    expect(deposits).toEqual([
      {
        txHash: hash(50),
        logIndex: -1,
        asset: "native",
        amount: 10n ** 18n,
        from: OTHER,
        height: 102n,
        timestamp: (1_700_000_000 + 102) * 1000,
      },
    ]);
  });

  it("ignores self-sends, zero-value, other recipients, contract creations and failed transactions", async () => {
    const chain = emptyChain();
    chain.blocks.set(101n, [
      tx(60, w, w, 5n), // self
      tx(61, OTHER, w, 0n), // no value
      tx(62, OTHER, PAIR, 5n), // someone else
      tx(63, OTHER, null, 5n), // contract creation
      tx(64, OTHER, w, 5n), // reverted
      tx(65, OTHER, w, 7n), // real
    ]);
    chain.failed.add(hash(64));
    const { source, calls } = fakeSource(chain);

    const { deposits } = await scanDeposits(source, options(), WALLET, "100", 101n);
    expect(deposits.map((d) => [d.txHash, d.amount])).toEqual([[hash(65), 7n]]);
    expect(calls.receipt.sort()).toEqual([hash(64), hash(65)]); // receipts only for candidates
  });

  it("does not read blocks when native scanning is off", async () => {
    const chain = emptyChain();
    chain.blocks.set(101n, [tx(70, OTHER, w, 5n)]);
    const { source, calls } = fakeSource(chain);
    const { deposits } = await scanDeposits(source, options({ scanNative: false }), WALLET, "100", 101n);
    expect(deposits).toEqual([]);
    expect(calls.blocks).toHaveLength(0);
  });

  it("returns token and native deposits ordered by height then log index", async () => {
    const chain = emptyChain();
    chain.logs.push({ token: TOKEN_A, txHash: hash(80), logIndex: 9, blockNumber: 102n, from: OTHER, amount: 1n });
    chain.senders.set(hash(80), OTHER);
    chain.blocks.set(102n, [tx(81, OTHER, w, 2n)]);
    chain.blocks.set(101n, [tx(82, OTHER, w, 3n)]);
    const { source } = fakeSource(chain);

    const { deposits } = await scanDeposits(source, options(), WALLET, "100", 102n);
    expect(deposits.map((d) => [d.height, d.logIndex])).toEqual([
      [101n, -1],
      [102n, -1],
      [102n, 9],
    ]);
  });
});

describe("scanDeposits: vault mode (operator-sent transactions are not deposits)", () => {
  const VAULT = "0x9999999999999999999999999999999999999999";
  const WETH = "0x4444444444444444444444444444444444444444";
  const ZERO = "0x0000000000000000000000000000000000000000";
  const tx = (n: number, from: string, to: string | null, value: bigint): ScanTx => ({ hash: hash(n), from, to, value });

  it("CRITICAL: WETH minted to the vault by a wrapNative the operator sent is not a deposit", async () => {
    const chain = emptyChain();
    chain.logs.push({ token: WETH, txHash: hash(100), logIndex: 0, blockNumber: 101n, from: ZERO, amount: 10n ** 18n });
    chain.senders.set(hash(100), OPERATOR);
    chain.targets.set(hash(100), VAULT);
    const { source } = fakeSource(chain);

    const result = await scanDeposits(source, options({ scanNative: false }), VAULT, "100", 101n, { ignoreSenders: [OPERATOR] });
    expect(result.deposits).toEqual([]);
  });

  it("swap output (router pays the vault inside the operator's swapV3 transaction) is not a deposit", async () => {
    const chain = emptyChain();
    chain.logs.push({ token: TOKEN_A, txHash: hash(110), logIndex: 4, blockNumber: 101n, from: PAIR, amount: 777n });
    chain.senders.set(hash(110), OPERATOR);
    chain.targets.set(hash(110), VAULT);
    const { source } = fakeSource(chain);
    const result = await scanDeposits(source, options({ scanNative: false }), VAULT, "100", 101n, {
      ignoreSenders: [OPERATOR.toUpperCase().replace("0X", "0x")],
    });
    expect(result.deposits).toEqual([]);
  });

  it("an ignored sender is skipped even when the transaction is not addressed to the wallet", async () => {
    const chain = emptyChain();
    chain.logs.push({ token: TOKEN_A, txHash: hash(120), logIndex: 0, blockNumber: 101n, from: OTHER, amount: 5n });
    chain.senders.set(hash(120), OPERATOR); // e.g. the operator transferring tokens it holds
    const { source } = fakeSource(chain);
    const ignored = await scanDeposits(source, options({ scanNative: false }), VAULT, "100", 101n, { ignoreSenders: [OPERATOR] });
    expect(ignored.deposits).toEqual([]);
    // Without the option the same transfer is a deposit.
    const counted = await scanDeposits(source, options({ scanNative: false }), VAULT, "100", 101n);
    expect(counted.deposits.map((d) => d.txHash)).toEqual([hash(120)]);
  });

  it("a transaction addressed to the wallet is the wallet's own code running, even if the sender is unknown to us", async () => {
    const chain = emptyChain();
    chain.logs.push({ token: TOKEN_A, txHash: hash(130), logIndex: 0, blockNumber: 101n, from: PAIR, amount: 5n });
    chain.senders.set(hash(130), OTHER);
    chain.targets.set(hash(130), VAULT);
    const { source } = fakeSource(chain);
    expect((await scanDeposits(source, options({ scanNative: false }), VAULT, "100", 101n)).deposits).toEqual([]);
  });

  it("a real deposit to the vault (sent by the user to the token contract) is still found next to ignored transfers", async () => {
    const chain = emptyChain();
    chain.logs.push({ token: TOKEN_A, txHash: hash(140), logIndex: 1, blockNumber: 101n, from: PAIR, amount: 1n }); // swap output
    chain.senders.set(hash(140), OPERATOR);
    chain.targets.set(hash(140), VAULT);
    chain.logs.push({ token: TOKEN_B, txHash: hash(141), logIndex: 2, blockNumber: 101n, from: OTHER, amount: 900n }); // user deposit
    chain.senders.set(hash(141), OTHER);
    const { source } = fakeSource(chain);

    const { deposits } = await scanDeposits(source, options({ scanNative: false }), VAULT, "100", 101n, { ignoreSenders: [OPERATOR] });
    expect(deposits.map((d) => [d.txHash, d.asset, d.amount])).toEqual([[hash(141), TOKEN_B, 900n]]);
  });

  it("native coin sent to the vault by an ignored sender is not a deposit; others still are", async () => {
    const chain = emptyChain();
    chain.blocks.set(101n, [tx(150, OPERATOR, VAULT, 5n), tx(151, OTHER, VAULT, 7n)]);
    const { source } = fakeSource(chain);
    const { deposits } = await scanDeposits(source, options(), VAULT, "100", 101n, { ignoreSenders: [OPERATOR] });
    expect(deposits.map((d) => [d.txHash, d.amount])).toEqual([[hash(151), 7n]]);
  });
});

describe("scanDeposits: logs no node keeps", () => {
  it("without native scanning the cursor goes to the tip at once, past the unreadable part", async () => {
    const chain = emptyChain();
    chain.logs.push({ token: TOKEN_A, txHash: hash(1), logIndex: 0, blockNumber: 990_500n, from: OTHER, amount: 5n });
    chain.senders.set(hash(1), OTHER);
    const { source } = fakeSource(chain);
    const read = source.getTransferLogs.bind(source);
    source.getTransferLogs = async (wallet, from, to) => {
      if (from < 990_000n) throw new LogsGoneError(new Error("pruned"));
      return read(wallet, from, to);
    };
    const result = await scanDeposits(source, options({ scanNative: false }), WALLET, "0", 1_000_000n);
    expect(result).toMatchObject({ cursor: "1000000", unchecked: { from: 1n, to: 989_999n } });
    expect(result.deposits.map((d) => d.amount)).toEqual([5n]);
  });

  it("the coin's blocks never pass the token logs, however short the nodes' ranges are", async () => {
    const chain = emptyChain();
    chain.logs.push({ token: TOKEN_A, txHash: hash(1), logIndex: 0, blockNumber: 1_200n, from: OTHER, amount: 5n });
    chain.senders.set(hash(1), OTHER);
    const { source } = fakeSource(chain);
    source.logSpan = () => 1n;
    const deposits = [];
    let at: { cursor: string; probe?: string | null } = { cursor: "1000", probe: "contract|tokens:1100" };
    for (let i = 0; i < 20 && at.cursor !== "1400"; i++) {
      const result = await scanDeposits(source, options(), WALLET, at.cursor, 1_400n, { probe: at.probe });
      expect(tokensReadTo(result)).toBeLessThanOrEqual(tokensReadTo(at) + 50n);
      deposits.push(...result.deposits);
      at = result;
    }
    expect(at.cursor).toBe("1400");
    expect(deposits.map((d) => d.amount)).toEqual([5n]);
  });

  it("gets past an oldest block that moves on with every read, in ranges of one block", async () => {
    const chain = emptyChain();
    chain.logs.push({ token: TOKEN_A, txHash: hash(1), logIndex: 0, blockNumber: 10_040n, from: OTHER, amount: 5n });
    chain.senders.set(hash(1), OTHER);
    const { source } = fakeSource(chain);
    const read = source.getTransferLogs.bind(source);
    source.logSpan = () => 1n;
    let oldest = 10_000n;
    source.getTransferLogs = async (wallet, from, to) => {
      if (from < oldest) throw new LogsGoneError(new Error("pruned"));
      if (from === oldest) oldest += 1n;
      return read(wallet, from, to);
    };
    const result = await scanDeposits(source, options({ scanNative: false }), WALLET, "0", 11_000n);
    expect(Number(result.cursor)).toBeGreaterThan(10_040);
    expect(result.unchecked!.to).toBeLessThan(10_010n);
    expect(result.deposits.map((d) => d.amount)).toEqual([5n]);
  });

  it("leaves out only blocks that are gone when the nodes' oldest block moves on meanwhile", async () => {
    const chain = emptyChain();
    chain.logs.push({ token: TOKEN_A, txHash: hash(1), logIndex: 0, blockNumber: 10_005n, from: OTHER, amount: 5n });
    chain.senders.set(hash(1), OTHER);
    const { source } = fakeSource(chain);
    const read = source.getTransferLogs.bind(source);
    let oldest = 10_000n;
    source.getTransferLogs = async (wallet, from, to) => {
      if (from === oldest && to > from) oldest += 1n; // dropped just before the wide read
      if (from < oldest) throw new LogsGoneError(new Error("pruned"));
      return read(wallet, from, to);
    };
    const result = await scanDeposits(source, options({ scanNative: false }), WALLET, "0", 11_000n);
    expect(result).toMatchObject({ cursor: "11000", unchecked: { from: 1n, to: 10_000n } });
    expect(result.deposits.map((d) => d.amount)).toEqual([5n]);
  });
});

describe("mapLimit", () => {
  it("starts nothing after a failure, and fails only once what was running has ended", async () => {
    const started: number[] = [];
    let running = 0;
    const work = mapLimit([0, 1, 2, 3, 4, 5, 6, 7], 3, async (i) => {
      started.push(i);
      running++;
      await new Promise((r) => setTimeout(r, i === 0 ? 1 : 15));
      running--;
      if (i === 0) throw new Error("first");
    });
    await expect(work).rejects.toThrow("first");
    expect(running).toBe(0);
    expect(started).toEqual([0, 1, 2]);
  });
});
