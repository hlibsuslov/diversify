import { describe, expect, it } from "vitest";
import { scanDeposits } from "../../src/chains/evm/scan.ts";
import type { AccountState, ScanLog, ScanOptions, ScanSource, ScanTx } from "../../src/chains/evm/scan.ts";
import type { DetectedDeposit } from "../../src/chains/types.ts";

const WALLET = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const TOKEN = "0xcccccccccccccccccccccccccccccccccccccccc";
const OPERATOR = "0xdddddddddddddddddddddddddddddddddddddddd";
const GAS = 21n;
const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
const options = (overrides: Partial<ScanOptions> = {}): ScanOptions => ({ scanNative: true, maxLogBlocks: 2000, maxNativeBlocks: 300, ...overrides });

interface World {
  /** Transactions per block (any sender and recipient). */
  blocks: Map<bigint, ScanTx[]>;
  failed: Set<string>;
  contract: boolean;
  /** Coin the wallet held before block 1. */
  opening: bigint;
  /** Coin credited by an internal call: it changes the balance but is in no block's transaction list. */
  internal: Map<bigint, bigint>;
  /** ERC-20 Transfer logs to the wallet, and who sent the transaction each one is in. */
  logs: ScanLog[];
  senders: Map<string, string>;
}
const emptyWorld = (over: Partial<World> = {}): World => ({
  blocks: new Map(),
  failed: new Set(),
  contract: false,
  opening: 5n,
  internal: new Map(),
  logs: [],
  senders: new Map(),
  ...over,
});

/** The wallet's balance and nonce after `block`, derived from the transactions: what a real node would answer. */
function stateOf(world: World, block: bigint): { balance: bigint; nonce: number } {
  let balance = world.opening;
  let nonce = 0;
  for (const [height, txs] of [...world.blocks].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (height > block) break;
    for (const t of txs) {
      const ok = !world.failed.has(t.hash);
      if (t.from.toLowerCase() === WALLET) {
        nonce++;
        balance -= GAS + (ok ? t.value : 0n);
      } else if (ok && t.to?.toLowerCase() === WALLET) balance += t.value;
    }
  }
  for (const [height, value] of world.internal) if (height <= block) balance += value;
  return { balance, nonce };
}

function fakeSource(world: World, extra: { noState?: boolean; stateFails?: (block: bigint) => boolean } = {}) {
  const calls = { blocks: [] as bigint[], states: [] as bigint[], codeReads: 0 };
  const source: ScanSource = {
    async getTransferLogs(_wallet, from, to) {
      return world.logs.filter((l) => l.blockNumber >= from && l.blockNumber <= to);
    },
    async getBlockWithTxs(blockNumber) {
      calls.blocks.push(blockNumber);
      return { timestamp: 1_700_000_000n + blockNumber, transactions: world.blocks.get(blockNumber) ?? [] };
    },
    async getBlockTimestamp(blockNumber) {
      return 1_700_000_000n + blockNumber;
    },
    async getTx(h) {
      const from = world.senders.get(h);
      if (!from) throw new Error("no such token transfer in this world");
      return { from, to: TOKEN };
    },
    async getTxSucceeded(h) {
      return !world.failed.has(h);
    },
  };
  if (!extra.noState) {
    source.getAccountState = async (_wallet, block, { code }): Promise<AccountState> => {
      calls.states.push(block);
      if (code) calls.codeReads++;
      if (extra.stateFails?.(block)) throw new Error("missing trie node");
      return { ...stateOf(world, block), plain: code ? !world.contract : null };
    };
  }
  return { source, calls };
}

const tx = (n: number, from: string, to: string, value: bigint): ScanTx => ({ hash: hash(n), from, to, value });
const block = (world: World, height: bigint, ...txs: ScanTx[]) => world.blocks.set(height, txs);

describe("EVM scan: coin balance probe", () => {
  it("the first scan baselines the wallet's state without reading any block", async () => {
    const world = emptyWorld();
    const { source, calls } = fakeSource(world);
    const result = await scanDeposits(source, options(), WALLET, null, 500n);
    expect(result).toEqual({ deposits: [], cursor: "500", probe: "500:5:0" });
    expect(calls.blocks).toHaveLength(0);
  });

  it("proves a quiet range with two reads instead of reading its blocks, and widens the range to what the logs allow", async () => {
    const world = emptyWorld();
    const { source, calls } = fakeSource(world);
    const result = await scanDeposits(source, options(), WALLET, "100", 5000n, { probe: "100:5:0" });
    expect(calls.blocks).toHaveLength(0);
    expect(result).toEqual({ deposits: [], cursor: "5000", probe: "5000:5:0" });
    expect(calls.states).toEqual([5000n]);
  });

  it("a long gap is crossed in a few wide scans that ask only for the current state, which nodes still serve", async () => {
    const world = emptyWorld();
    const { source, calls } = fakeSource(world, { stateFails: (block) => block < 240_000n }); // old state is pruned
    let cursor = "100";
    let probe: string | undefined = "100:5:0";
    const steps: string[] = [];
    for (let i = 0; i < 5 && BigInt(cursor) < 250_000n; i++) {
      const r = await scanDeposits(source, options(), WALLET, cursor, 250_000n, { probe });
      steps.push(r.cursor);
      cursor = r.cursor;
      probe = r.probe;
    }
    expect(steps).toEqual(["100100", "200100", "250000"]); // 100,000 blocks (the token logs' span) per scan
    expect(probe).toBe("250000:5:0");
    expect(calls.blocks).toHaveLength(0);
    expect(new Set(calls.states)).toEqual(new Set([250_000n]));
  });

  it("a deposit inside a long gap is still found: the balance differs now, so the blocks are read", async () => {
    const world = emptyWorld();
    block(world, 150n, tx(1, OTHER, WALLET, 4n));
    const { source } = fakeSource(world, { stateFails: (b) => b < 240_000n });
    const result = await scanDeposits(source, options(), WALLET, "100", 250_000n, { probe: "100:5:0" });
    expect(result.deposits.map((d) => d.amount)).toEqual([4n]);
  });

  it("a coin deposit moves the balance, so the blocks are read and the deposit is found", async () => {
    const world = emptyWorld();
    block(world, 250n, tx(1, OTHER, WALLET, 7n));
    const { source, calls } = fakeSource(world);
    const result = await scanDeposits(source, options(), WALLET, "100", 5000n, { probe: "100:5:0" });
    expect(result.deposits.map((d) => [d.txHash, d.amount, d.height])).toEqual([[hash(1), 7n, 250n]]);
    expect(result.cursor).toBe("400"); // the usual 300-block slice
    expect(calls.blocks).toHaveLength(300);
    expect(result.probe).toBe("400:12:0"); // baseline for the next range already includes the deposit

    // From there on the wallet is quiet again.
    const next = await scanDeposits(source, options(), WALLET, result.cursor, 5000n, { probe: result.probe });
    expect(next.deposits).toEqual([]);
    expect(next.cursor).toBe("5000");
    expect(calls.blocks).toHaveLength(300);
  });

  it("a transaction the wallet sent moves its nonce, so the blocks are read even when the balance is unchanged", async () => {
    const world = emptyWorld({ opening: 100n });
    // Outgoing 0 value at a fee of GAS, then an incoming transfer of exactly that fee: the balance ends where it began.
    block(world, 150n, tx(1, WALLET, OTHER, 0n));
    block(world, 160n, tx(2, OTHER, WALLET, GAS));
    expect(stateOf(world, 100n)).toEqual({ balance: 100n, nonce: 0 });
    expect(stateOf(world, 5000n)).toEqual({ balance: 100n, nonce: 1 });
    const { source } = fakeSource(world);
    const result = await scanDeposits(source, options(), WALLET, "100", 5000n, { probe: "100:100:0" });
    expect(result.deposits.map((d) => d.amount)).toEqual([GAS]);
  });

  it("a contract wallet is never skipped, and is not re-probed on every scan", async () => {
    const world = emptyWorld({ contract: true });
    block(world, 130n, tx(1, OTHER, WALLET, 9n));
    const { source, calls } = fakeSource(world);
    const first = await scanDeposits(source, options(), WALLET, null, 100n);
    expect(first.probe).toBe("contract");

    const statesBefore = calls.states.length;
    const result = await scanDeposits(source, options(), WALLET, "100", 5000n, { probe: first.probe });
    expect(result.deposits.map((d) => d.amount)).toEqual([9n]);
    expect(calls.blocks).toHaveLength(300);
    expect(result.probe).toBe("contract");
    expect(calls.states).toHaveLength(statesBefore);
  });

  it("falls back to reading the blocks when the node cannot answer, and still returns the deposit", async () => {
    const world = emptyWorld();
    block(world, 120n, tx(1, OTHER, WALLET, 3n));
    const { source, calls } = fakeSource(world, { stateFails: () => true });
    const result = await scanDeposits(source, options(), WALLET, "100", 5000n, { probe: "100:5:0" });
    expect(result.deposits.map((d) => d.amount)).toEqual([3n]);
    expect(calls.blocks).toHaveLength(300);
    expect(result.probe).toBeUndefined(); // nothing to keep: the next scan starts without a baseline
  });

  it("ignores a stored baseline that is not for this cursor", async () => {
    const world = emptyWorld();
    block(world, 120n, tx(1, OTHER, WALLET, 3n));
    const { source, calls } = fakeSource(world);
    const result = await scanDeposits(source, options(), WALLET, "100", 5000n, { probe: "7:5:0" });
    expect(result.deposits).toHaveLength(1);
    expect(calls.blocks).toHaveLength(300);
    const garbage = await scanDeposits(source, options(), WALLET, "100", 5000n, { probe: "nonsense" });
    expect(garbage.deposits).toHaveLength(1);
  });

  it("returns the baseline unchanged when there is nothing new to scan", async () => {
    const { source } = fakeSource(emptyWorld());
    expect(await scanDeposits(source, options(), WALLET, "500", 500n, { probe: "500:5:0" })).toEqual({ deposits: [], cursor: "500", probe: "500:5:0" });
  });

  it("does nothing different without a state source or with coin scanning off", async () => {
    const world = emptyWorld();
    block(world, 120n, tx(1, OTHER, WALLET, 3n));
    const plain = fakeSource(world, { noState: true });
    const noState = await scanDeposits(plain.source, options(), WALLET, "100", 5000n, { probe: "100:5:0" });
    expect(noState).toMatchObject({ cursor: "400" });
    expect(noState.probe).toBeUndefined();
    expect(noState.deposits).toHaveLength(1);

    const tokensOnly = fakeSource(world);
    const result = await scanDeposits(tokensOnly.source, options({ scanNative: false }), WALLET, "100", 5000n, { probe: "100:5:0" });
    expect(result.probe).toBeUndefined();
    expect(tokensOnly.calls.states).toHaveLength(0);
  });

  it("counts a deposit exactly once whichever way the range is cut", async () => {
    const world = emptyWorld();
    block(world, 400n, tx(1, OTHER, WALLET, 7n));
    const { source } = fakeSource(world);
    const found: DetectedDeposit[] = [];
    let cursor = "100";
    let probe: string | undefined = "100:5:0";
    for (let i = 0; i < 10 && BigInt(cursor) < 3000n; i++) {
      const r = await scanDeposits(source, options(), WALLET, cursor, 3000n, probe ? { probe } : {});
      found.push(...r.deposits);
      cursor = r.cursor;
      probe = r.probe;
    }
    expect(cursor).toBe("3000");
    expect(found.map((d) => d.txHash)).toEqual([hash(1)]);
  });
});

describe("EVM scan: the coin probe never hides token deposits", () => {
  const transfer = (n: number, blockNumber: bigint, amount: bigint): ScanLog => ({
    token: TOKEN,
    txHash: hash(n),
    logIndex: n,
    blockNumber,
    from: OTHER,
    amount,
  });
  const addTransfer = (world: World, n: number, blockNumber: bigint, amount: bigint) => {
    world.logs.push(transfer(n, blockNumber, amount));
    world.senders.set(hash(n), OTHER);
  };

  it("an account whose balance and nonce are unchanged still gets the ERC-20 transfer it received in the range", async () => {
    const world = emptyWorld();
    addTransfer(world, 9, 250n, 1000n);
    expect(stateOf(world, 5000n)).toEqual(stateOf(world, 100n));
    const { source, calls } = fakeSource(world);
    const result = await scanDeposits(source, options(), WALLET, "100", 5000n, { probe: "100:5:0" });
    expect(calls.blocks).toHaveLength(0); // the quiet range's blocks are not read for coin...
    expect(result.deposits.map((d) => [d.txHash, d.asset, d.amount, d.height, d.logIndex])).toEqual([[hash(9), TOKEN, 1000n, 250n, 9]]); // ...but its token logs are
    expect(result).toMatchObject({ cursor: "5000", probe: "5000:5:0" });
    expect(result.unexplained).toBeUndefined();
  });

  it("every token transfer of a long gap is found, once, across the wide scans that skip its blocks", async () => {
    const world = emptyWorld();
    addTransfer(world, 1, 150n, 10n);
    addTransfer(world, 2, 100_150n, 20n);
    addTransfer(world, 3, 249_999n, 30n);
    const { source, calls } = fakeSource(world, { stateFails: (b) => b < 240_000n });
    const found: bigint[] = [];
    let cursor = "100";
    let probe: string | undefined = "100:5:0";
    for (let i = 0; i < 5 && BigInt(cursor) < 250_000n; i++) {
      const r = await scanDeposits(source, options(), WALLET, cursor, 250_000n, { probe });
      found.push(...r.deposits.map((d) => d.amount));
      cursor = r.cursor;
      probe = r.probe;
    }
    expect(cursor).toBe("250000");
    expect(found).toEqual([10n, 20n, 30n]);
    expect(calls.blocks).toHaveLength(0);
  });

  it("a token transfer sent by the wallet itself is still not a deposit, quiet range or not", async () => {
    const world = emptyWorld();
    world.logs.push({ token: TOKEN, txHash: hash(5), logIndex: 0, blockNumber: 200n, from: OTHER, amount: 1n });
    world.senders.set(hash(5), WALLET);
    const { source } = fakeSource(world);
    const result = await scanDeposits(source, options(), WALLET, "100", 5000n, { probe: "100:5:0" });
    expect(result.deposits).toEqual([]);
  });
});

describe("EVM scan: coin that arrives without a visible transfer", () => {
  const scan = (world: World, probe: string | null, extra: Partial<Parameters<typeof scanDeposits>[5]> = {}, opts: Partial<ScanOptions> = {}) => {
    const fake = fakeSource(world);
    return { ...fake, run: () => scanDeposits(fake.source, options(opts), WALLET, "100", 5000n, { ...(probe ? { probe } : {}), ...extra }) };
  };

  it("reports an internal transfer, does not credit it, and does not repeat the report", async () => {
    const world = emptyWorld();
    world.internal.set(150n, 9n);
    const { source, run } = scan(world, "100:5:0");
    const result = await run();
    expect(result.deposits).toEqual([]);
    expect(result.unexplained).toEqual({ amount: 9n, height: 400n }); // the end of the 300-block slice that was read
    expect(result.probe).toBe("400:14:0"); // the arrival is part of the next baseline

    const next = await scanDeposits(source, options(), WALLET, result.cursor, 5000n, { probe: result.probe });
    expect(next.unexplained).toBeUndefined();
    expect(next).toMatchObject({ deposits: [], cursor: "5000", probe: "5000:14:0" });
  });

  it("subtracts what the visible transfers explain: only the remainder is unexplained", async () => {
    const world = emptyWorld();
    block(world, 250n, tx(1, OTHER, WALLET, 7n));
    world.internal.set(300n, 4n);
    const result = await scan(world, "100:5:0").run();
    expect(result.deposits.map((d) => d.amount)).toEqual([7n]);
    expect(result.unexplained).toEqual({ amount: 4n, height: 400n });
  });

  it("says nothing when a visible deposit explains the whole change, and a failed one adds nothing", async () => {
    const world = emptyWorld();
    block(world, 250n, tx(1, OTHER, WALLET, 7n), tx(2, OTHER, WALLET, 50n));
    world.failed.add(hash(2));
    const { run } = scan(world, "100:5:0");
    const result = await run();
    expect(result.deposits.map((d) => d.amount)).toEqual([7n]);
    expect(result.unexplained).toBeUndefined();
  });

  it("a transfer from an ignored sender is visible, so it is neither a deposit nor an unexplained arrival", async () => {
    const world = emptyWorld();
    block(world, 250n, tx(1, OPERATOR, WALLET, 6n));
    const result = await scan(world, "100:5:0", { ignoreSenders: [OPERATOR] }).run();
    expect(result.deposits).toEqual([]);
    expect(result.unexplained).toBeUndefined();
  });

  it("is not judged when the wallet sent a transaction in the range: its fee and value make the balance prove nothing", async () => {
    const world = emptyWorld({ opening: 100n });
    block(world, 150n, tx(1, WALLET, OTHER, 0n)); // nonce 0 -> 1, fee GAS
    world.internal.set(160n, 50n);
    const result = await scan(world, "100:100:0").run();
    expect(result.unexplained).toBeUndefined();
    expect(result.probe).toBe("400:129:1");

    // The same credit with no own transaction is reported.
    const quietWallet = emptyWorld({ opening: 100n });
    quietWallet.internal.set(160n, 50n);
    expect((await scan(quietWallet, "100:100:0").run()).unexplained).toEqual({ amount: 50n, height: 400n });
  });

  it("is only judged against a baseline taken at this cursor, for a plain account, with coin scanning on", async () => {
    const internal = () => emptyWorld({ internal: new Map([[150n, 9n]]) });
    expect((await scan(internal(), null).run()).unexplained).toBeUndefined(); // no baseline
    expect((await scan(internal(), "7:5:0").run()).unexplained).toBeUndefined(); // baseline of another height
    expect((await scan(internal(), "100:5:0", {}, { scanNative: false }).run()).unexplained).toBeUndefined();
    expect((await scan({ ...internal(), contract: true }, "100:5:0").run()).unexplained).toBeUndefined(); // a contract
    expect((await scan({ ...internal(), contract: true }, "contract").run()).unexplained).toBeUndefined();

    const noState = fakeSource(internal(), { noState: true });
    expect((await scanDeposits(noState.source, options(), WALLET, "100", 5000n, { probe: "100:5:0" })).unexplained).toBeUndefined();
    const unreadable = fakeSource(internal(), { stateFails: () => true });
    expect((await scanDeposits(unreadable.source, options(), WALLET, "100", 5000n, { probe: "100:5:0" })).unexplained).toBeUndefined();
  });

  it("an arrival inside a later slice of a long range is reported by the slice that contains it, and only once", async () => {
    const world = emptyWorld();
    world.internal.set(250n, 9n);
    const { source } = fakeSource(world);
    const reports: bigint[] = [];
    let cursor = "100";
    let probe: string | undefined = "100:5:0";
    for (let i = 0; i < 20 && BigInt(cursor) < 5000n; i++) {
      const r = await scanDeposits(source, options({ maxNativeBlocks: 100 }), WALLET, cursor, 5000n, { probe });
      if (r.unexplained) reports.push(r.unexplained.amount, r.unexplained.height);
      cursor = r.cursor;
      probe = r.probe;
    }
    expect(reports).toEqual([9n, 300n]); // slices 101-200 (nothing), 201-300 (the arrival)
  });
});

/** Small deterministic generator, so a failure can be replayed. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe("EVM scan: the probe never changes what is found", () => {
  it("random chains: the same deposits as reading every block, in any number of scans", async () => {
    let saved = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const rand = rng(seed);
      const world = emptyWorld({ opening: BigInt(Math.floor(rand() * 50)) });
      const top = 300n + BigInt(Math.floor(rand() * 2500));
      let n = 0;
      const incoming = new Set<string>();
      for (let b = 1n; b <= top; b++) {
        if (rand() > (seed % 2 ? 0.02 : 0.002)) continue; // busy chains and quiet ones
        const txs: ScanTx[] = [];
        const kinds = Math.floor(rand() * 3) + 1;
        for (let k = 0; k < kinds; k++) {
          const r = rand();
          const id = ++n;
          if (r < 0.4) {
            txs.push(tx(id, OTHER, WALLET, BigInt(1 + Math.floor(rand() * 9))));
            if (rand() < 0.15) world.failed.add(hash(id));
            else incoming.add(hash(id));
          } else if (r < 0.65)
            txs.push(tx(id, WALLET, OTHER, BigInt(Math.floor(rand() * 3)))); // own transaction
          else txs.push(tx(id, OTHER, OTHER, 5n)); // unrelated
        }
        world.blocks.set(b, txs);
      }

      const run = async (withProbe: boolean) => {
        const { source, calls } = fakeSource(world, { noState: !withProbe });
        const found: string[] = [];
        let cursor: string | null = null;
        let probe: string | undefined;
        // Scanning proceeds in a few steps over a growing chain, like a node that keeps producing blocks.
        const heads = [top / 3n, (2n * top) / 3n, top].map((h) => (h < 1n ? 1n : h));
        for (const head of heads) {
          if (cursor === null) {
            const first = await scanDeposits(source, options(), WALLET, null, 1n, {});
            cursor = first.cursor;
            probe = first.probe;
          }
          for (let guard = 0; guard < 50 && BigInt(cursor) < head; guard++) {
            const r = await scanDeposits(source, options(), WALLET, cursor, head, probe ? { probe } : {});
            found.push(...r.deposits.map((d) => d.txHash));
            cursor = r.cursor;
            probe = r.probe;
          }
          expect(cursor).toBe(head.toString());
        }
        return { found: found.sort(), blocks: calls.blocks.length };
      };

      const full = await run(false);
      const probed = await run(true);
      const expected = [...incoming]
        .filter((h) => {
          const height = [...world.blocks].find(([, txs]) => txs.some((t) => t.hash === h))![0];
          return height > 1n; // the wallet is baselined at block 1: earlier history is not scanned
        })
        .sort();
      expect(probed.found, `seed ${seed}`).toEqual(full.found);
      expect(full.found, `seed ${seed}`).toEqual(expected);
      expect(probed.blocks, `seed ${seed}`).toBeLessThanOrEqual(full.blocks);
      if (probed.blocks < full.blocks) saved++;
    }
    expect(saved).toBeGreaterThan(40); // the shortcut really is taken, so the equality above means something
  });
});

describe("EVM scan: unexplained coin, random chains", () => {
  it("without own transactions, every coin is a deposit or an unexplained arrival, exactly once, however the range is cut", async () => {
    let reported = 0;
    for (let seed = 1; seed <= 100; seed++) {
      const rand = rng(seed * 7919);
      const world = emptyWorld({ opening: BigInt(Math.floor(rand() * 50)) });
      const top = 300n + BigInt(Math.floor(rand() * 2500));
      let n = 0;
      let visible = 0n;
      let internal = 0n;
      for (let b = 1n; b <= top; b++) {
        if (rand() > (seed % 2 ? 0.02 : 0.003)) continue;
        const id = ++n;
        const value = BigInt(1 + Math.floor(rand() * 9));
        const r = rand();
        if (r < 0.45) {
          block(world, b, tx(id, OTHER, WALLET, value));
          if (rand() < 0.15) world.failed.add(hash(id));
          else if (b > 1n) visible += value;
        } else if (r < 0.8) {
          world.internal.set(b, (world.internal.get(b) ?? 0n) + value);
          if (b > 1n) internal += value;
        } else block(world, b, tx(id, OTHER, OTHER, 5n)); // unrelated
      }

      const { source } = fakeSource(world);
      let cursor: string | null = null;
      let probe: string | undefined;
      let deposited = 0n;
      let unexplained = 0n;
      for (const head of [top / 3n, (2n * top) / 3n, top].map((h) => (h < 1n ? 1n : h))) {
        if (cursor === null) {
          const first = await scanDeposits(source, options(), WALLET, null, 1n, {});
          cursor = first.cursor;
          probe = first.probe;
        }
        for (let guard = 0; guard < 50 && BigInt(cursor) < head; guard++) {
          const r = await scanDeposits(source, options({ maxNativeBlocks: 40 + Math.floor(rand() * 300) }), WALLET, cursor, head, probe ? { probe } : {});
          for (const d of r.deposits) deposited += d.amount;
          if (r.unexplained) {
            unexplained += r.unexplained.amount;
            reported++;
          }
          cursor = r.cursor;
          probe = r.probe;
        }
        expect(cursor).toBe(head.toString());
      }
      expect(deposited, `seed ${seed}: deposits`).toBe(visible);
      expect(unexplained, `seed ${seed}: unexplained`).toBe(internal);
    }
    expect(reported).toBeGreaterThan(50); // the property is exercised, not vacuous
  });
});
