import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeCursor, encodeCursor } from "../../src/chains/solana/cursor.ts";
import { fastClock } from "../fast-clock.ts";
import { addr, driver, JUP, mockNetwork, twoEndpoints, parsedTx, RpcError, rpcContext, sig, sigInfo, TOKEN_PROGRAM, USDC } from "./helpers.ts";

// The pool paces its requests and waits out refusals: on a simulated clock.
beforeEach(() => fastClock());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const WALLET = addr(1);
const SENDER = addr(2);
const WALLET_ATA = addr(4); // USDC account of the wallet
const SENDER_ATA = addr(3);
const sol = (n: number) => n * 1_000_000_000;

interface Ledger {
  /** Newest first, like the RPC. */
  sigs: Record<string, ReturnType<typeof sigInfo>[]>;
  txs: Record<string, ReturnType<typeof parsedTx> | null>;
  tokenAccounts: Record<string, string[]>;
  /** Signatures the node no longer has. */
  pruned?: string[];
  /** The first block the node still has (default: all of them). */
  firstAvailable?: number;
  /** The last block this node has seen; asked for something newer it refuses, as nodes do. Default: it is never behind. */
  at?: number;
  /** The node fails to say which block that is. */
  firstError?: boolean;
}

/** A fake RPC node that applies before/until/limit the way getSignaturesForAddress does. */
function fakeNode(ledger: Ledger) {
  const behind = (config: unknown) => {
    const asked = (config as { minContextSlot?: number } | undefined)?.minContextSlot;
    return asked !== undefined && ledger.at !== undefined && asked > ledger.at
      ? new RpcError(-32016, "Minimum context slot has not been reached", { contextSlot: ledger.at })
      : null;
  };
  return mockNetwork({
    rpc: {
      getTokenAccountsByOwner: ([owner, filter, config]) => {
        const refused = behind(config);
        if (refused) return refused;
        const programId = (filter as { programId: string }).programId;
        const accounts = programId === TOKEN_PROGRAM ? (ledger.tokenAccounts[owner as string] ?? []) : [];
        return rpcContext(
          accounts.map((pubkey) => ({
            pubkey,
            account: { data: ["", "base64"], executable: false, lamports: 2039280, owner: programId, rentEpoch: 0, space: 165 },
          })),
        );
      },
      getSignaturesForAddress: ([address, config]) => {
        const refused = behind(config);
        if (refused) return refused;
        const { before, until, limit } = config as { before?: string; until?: string; limit?: number };
        let list = ledger.sigs[address as string] ?? [];
        if (before) list = list.slice(list.findIndex((s) => s.signature === before) + 1);
        if (until) {
          const stop = list.findIndex((s) => s.signature === until);
          if (stop >= 0) list = list.slice(0, stop);
          // A node that pruned its history no longer knows an old signature and refuses the request, as public RPCs do.
          else if (ledger.pruned?.includes(until)) return new RpcError(-32020, `Transaction ${until} not found`);
        }
        return list.slice(0, limit ?? 1000);
      },
      getFirstAvailableBlock: () => (ledger.firstError ? new RpcError(-32603, "Internal error") : (ledger.firstAvailable ?? 0)),
      getTransaction: ([signature]) => ledger.txs[signature as string] ?? null,
    },
  });
}

const nativeDeposit = (slot: number, amount = 2) =>
  parsedTx({ slot, signers: [SENDER], others: [WALLET], pre: [sol(9), sol(1)], post: [sol(9) - sol(amount) - 5000, sol(1) + sol(amount)] });
/** USDC lands in an existing token account: the wallet address is not part of the transaction. */
const tokenDeposit = (slot: number, amount = 250) =>
  parsedTx({
    slot,
    signers: [SENDER],
    others: [SENDER_ATA, WALLET_ATA, TOKEN_PROGRAM],
    pre: [sol(1), 2039280, 2039280, 1],
    post: [sol(1) - 5000, 2039280, 2039280, 1],
    preTokens: [
      { accountIndex: 1, mint: USDC, owner: SENDER, amount: 1000 },
      { accountIndex: 2, mint: USDC, owner: WALLET, amount: 100 },
    ],
    postTokens: [
      { accountIndex: 1, mint: USDC, owner: SENDER, amount: 1000 - amount },
      { accountIndex: 2, mint: USDC, owner: WALLET, amount: 100 + amount },
    ],
  });
/** The wallet's own swap: signed by it, and it delivers tokens to its USDC account. */
const ownSwap = (slot: number) =>
  parsedTx({
    slot,
    signers: [WALLET],
    others: [WALLET_ATA],
    pre: [sol(2), 2039280],
    post: [sol(2) - 10_000, 2039280],
    preTokens: [{ accountIndex: 1, mint: USDC, owner: WALLET, amount: 100 }],
    postTokens: [{ accountIndex: 1, mint: USDC, owner: WALLET, amount: 9_000_100 }],
  });

describe("scanDeposits", () => {
  it("asks for a wallet with many token accounts at no more than 10 requests a second, what a free node takes", async () => {
    const at: number[] = [];
    const noted =
      <T>(answer: T) =>
      () => (at.push(performance.now()), answer);
    const accounts = Array.from({ length: 11 }, (_, i) => ({
      pubkey: addr(200 + i),
      account: { data: ["", "base64"], executable: false, lamports: 1, owner: TOKEN_PROGRAM, rentEpoch: 0, space: 165 },
    }));
    mockNetwork({ rpc: { getTokenAccountsByOwner: noted(rpcContext(accounts)), getSignaturesForAddress: noted([]) } });
    await driver().scanDeposits(WALLET, encodeCursor({ height: 10n, sigs: {} }), 100n);
    expect(at.length).toBeGreaterThanOrEqual(14);
    expect(Math.max(...at.map((t) => at.filter((x) => x >= t && x < t + 1_000).length))).toBeLessThanOrEqual(10);
  });

  describe("a node behind the one that gave the safe height", () => {
    const cursor = encodeCursor({ height: 130n, sigs: {} });
    const old: Ledger = { at: 137, sigs: {}, txs: {}, tokenAccounts: {} };
    const current: Ledger = {
      at: 150,
      sigs: { [WALLET_ATA]: [sigInfo(sig(33), 138)] },
      txs: { [sig(33)]: tokenDeposit(138) },
      tokenAccounts: { [WALLET]: [WALLET_ATA] },
    };

    it("never moves the cursor past a deposit it does not know of: the scan fails, and the next one finds the deposit", async () => {
      fakeNode(old);
      await expect(driver().scanDeposits(WALLET, cursor, 140n)).rejects.toThrow();
      fakeNode(current);
      expect((await driver().scanDeposits(WALLET, cursor, 145n)).deposits.map((d) => d.txHash)).toEqual([sig(33)]);
    });

    it("is passed over for one that has the blocks, and is not marked as failing", async () => {
      const d = twoEndpoints(
        () => fakeNode(old),
        () => fakeNode(current),
      );
      const r = await d.scanDeposits(WALLET, cursor, 140n);
      expect(r.deposits.map((x) => x.txHash)).toEqual([sig(33)]);
      expect(decodeCursor(r.cursor).height).toBe(140n);
      expect(d.rpcPool.endpoints.map((e) => e.breaker.failures)).toEqual([0, 0]);
    });
  });

  // Production (NODE_ENV=production, as in the Docker image) gets SolanaError messages without the server's text: "Solana error #-32020".
  it.each(["test", "production"])(
    "a cursor older than the node's history: the scan goes on from the cursor's height instead of failing forever (NODE_ENV=%s)",
    async (env) => {
      vi.stubEnv("NODE_ENV", env);
      // The wallet saw nothing for days; its known signatures (11, 21) are gone from the node, a deposit came in since.
      const ledger: Ledger = {
        sigs: {
          [WALLET]: [sigInfo(sig(31), 130)],
          [WALLET_ATA]: [sigInfo(sig(33), 125), sigInfo(sig(22), 90)],
        },
        txs: { [sig(31)]: nativeDeposit(130), [sig(33)]: tokenDeposit(125) },
        tokenAccounts: { [WALLET]: [WALLET_ATA] },
        pruned: [sig(11), sig(21)],
      };
      fakeNode(ledger);
      const previous = encodeCursor({ height: 100n, sigs: { [WALLET]: sig(11), [WALLET_ATA]: sig(21) } });

      const result = await driver().scanDeposits(WALLET, previous, 140n);

      expect(result.deposits.map((d) => d.txHash).sort()).toEqual([sig(31), sig(33)].sort());
      // Nothing at or below the old height is taken again (sig 22 at slot 90 was seen before), and the cursor moves on.
      expect(decodeCursor(result.cursor)).toMatchObject({ height: 140n, sigs: { [WALLET]: sig(31), [WALLET_ATA]: sig(33) } });
    },
  );

  describe("a cursor older than any node's history", () => {
    const previous = encodeCursor({ height: 100n, sigs: { [WALLET]: sig(11), [WALLET_ATA]: sig(21) } });
    const ledger = (): Ledger => ({
      sigs: { [WALLET]: [sigInfo(sig(31), 400_000)], [WALLET_ATA]: [] },
      txs: { [sig(31)]: nativeDeposit(400_000) },
      tokenAccounts: { [WALLET]: [WALLET_ATA] },
      pruned: [sig(11), sig(21)],
      firstAvailable: 300_000,
    });
    /** Scans every ten minutes, from where the last one left off, until one reports a range or `max` are done. */
    async function follow(max: number, d = driver()) {
      fastClock();
      let cursor = previous;
      for (let scans = 1; scans <= max; scans++) {
        const r = await d.scanDeposits(WALLET, cursor, 500_000n + BigInt(scans));
        if (r.unchecked) return { scans, r };
        expect(decodeCursor(r.cursor).height).toBe(100n);
        expect(r.behind).toMatch(/history/);
        // What can be read is credited meanwhile.
        expect(r.deposits.map((x) => x.txHash)).toEqual([sig(31)]);
        cursor = r.cursor;
        vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
      }
      return null;
    }
    afterEach(() => void vi.useRealTimers());

    it("gives the range up only after looking for an hour, and says so once", async () => {
      fakeNode(ledger());
      const end = await follow(20);
      expect(end?.scans).toBeGreaterThanOrEqual(6);
      expect(end?.r.unchecked).toEqual({ from: 101n, to: 299_999n });
      expect(decodeCursor(end!.r.cursor).sigs).toEqual({ [WALLET]: sig(31) });
      expect((await driver().scanDeposits(WALLET, end!.r.cursor, 600_000n)).unchecked).toBeUndefined();
    });

    it("is not fooled by a URL whose nodes answer in turn: the list of the short one, the first block of the long one", async () => {
      let turn = 0;
      const l = ledger();
      fakeNode(l);
      Object.defineProperty(l, "firstAvailable", { get: () => (turn++ % 2 ? 300_000 : 0) });
      const r = await driver().scanDeposits(WALLET, previous, 500_000n);
      expect(decodeCursor(r.cursor).height).toBe(100n);
      expect(r.behind).toMatch(/history/);
    });

    it("one look whose first-block answers all came from the long node decides nothing: the next look finds the deposit", async () => {
      const l = ledger();
      l.firstAvailable = 0; // every answer from the long node, the list from the short one
      fakeNode(l);
      fastClock();
      const r = await driver().scanDeposits(WALLET, previous, 500_000n);
      expect(decodeCursor(r.cursor).height).toBe(100n);
      vi.setSystemTime(Date.now() + 11 * 60_000);
      l.sigs[WALLET]!.push(sigInfo(sig(41), 5_000));
      l.txs[sig(41)] = nativeDeposit(5_000);
      const next = await driver().scanDeposits(WALLET, r.cursor, 500_100n);
      expect(next.deposits.map((d) => d.txHash)).toEqual([sig(41), sig(31)]);
    });

    it("goes on without a report when six looks agree that every block is there and only the list is short", async () => {
      const l = ledger();
      l.firstAvailable = 0;
      fakeNode(l);
      fastClock();
      let cursor = previous;
      for (let i = 0; i < 6; i++) {
        expect(decodeCursor(cursor).height).toBe(100n);
        const r = await driver().scanDeposits(WALLET, cursor, 500_000n);
        expect(r.unchecked).toBeUndefined();
        cursor = r.cursor;
        vi.setSystemTime(Date.now() + 11 * 60_000);
      }
      expect(decodeCursor(cursor).height).toBe(500_000n);
    });

    it("waits three hours for an endpoint that does not answer, which may have it, then gives the range up without it", async () => {
      fakeNode(ledger());
      const end = await follow(40, driver({ fallbackRpcUrls: ["https://archive.example/"] }));
      expect(end?.scans).toBeGreaterThan(18);
      expect(end?.scans).toBeLessThan(26);
      expect(end?.r.unchecked).toEqual({ from: 101n, to: 299_999n });
    });

    it("never gives it up for one failed answer about the first block, and finds the deposit when the node is back", async () => {
      const l = ledger();
      l.firstAvailable = undefined as never;
      l.firstError = true;
      fakeNode(l);
      fastClock();
      const r = await driver().scanDeposits(WALLET, previous, 500_000n);
      expect(r.unchecked).toBeUndefined();
      expect(decodeCursor(r.cursor).height).toBe(100n);
      vi.setSystemTime(Date.now() + 11 * 60_000);
      l.firstError = false;
      l.firstAvailable = 0;
      l.sigs[WALLET]!.push(sigInfo(sig(41), 5_000), sigInfo(sig(11), 90));
      l.sigs[WALLET_ATA]!.push(sigInfo(sig(21), 80));
      l.txs[sig(41)] = nativeDeposit(5_000);
      const next = await driver().scanDeposits(WALLET, r.cursor, 500_100n);
      expect(next.deposits.map((d) => d.txHash)).toEqual([sig(41), sig(31)]);
      expect(decodeCursor(next.cursor).height).toBe(500_100n);
      expect(next.unchecked).toBeUndefined();
    });
  });

  it("reports nothing when a node still has every block since the cursor", async () => {
    fakeNode({ sigs: { [WALLET]: [], [WALLET_ATA]: [] }, txs: {}, tokenAccounts: { [WALLET]: [WALLET_ATA] }, pruned: [sig(11)], firstAvailable: 90 });
    const previous = encodeCursor({ height: 100n, sigs: { [WALLET]: sig(11) } });
    expect((await driver().scanDeposits(WALLET, previous, 500_000n)).unchecked).toBeUndefined();
  });

  it("starts from toHeight on a null cursor: no deposits, newest signatures at or below toHeight recorded", async () => {
    const ledger: Ledger = {
      sigs: {
        [WALLET]: [sigInfo(sig(13), 105), sigInfo(sig(12), 95), sigInfo(sig(11), 90)],
        [WALLET_ATA]: [sigInfo(sig(21), 80)],
      },
      txs: {},
      tokenAccounts: { [WALLET]: [WALLET_ATA] },
    };
    const net = fakeNode(ledger);

    const result = await driver().scanDeposits(WALLET, null, 100n);

    expect(result.deposits).toEqual([]);
    expect(decodeCursor(result.cursor)).toEqual({ height: 100n, sigs: { [WALLET]: sig(12), [WALLET_ATA]: sig(21) } });
    expect(net.calls("getTransaction")).toHaveLength(0);
    expect(
      net
        .calls("getTokenAccountsByOwner")
        .map((c) => (c.params[1] as { programId: string }).programId)
        .sort(),
    ).toEqual([TOKEN_PROGRAM, "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"].sort());
  });

  it("finds native and token-account deposits, skips the wallet's own swap, failures and anything above toHeight", async () => {
    const ledger: Ledger = {
      sigs: {
        [WALLET]: [sigInfo(sig(40), 140), sigInfo(sig(32), 120), sigInfo(sig(31), 110), sigInfo(sig(12), 95)],
        [WALLET_ATA]: [sigInfo(sig(32), 120), sigInfo(sig(33), 115), sigInfo(sig(34), 112, { InstructionError: [0, "Custom"] }), sigInfo(sig(21), 80)],
      },
      txs: {
        [sig(40)]: nativeDeposit(140),
        [sig(32)]: ownSwap(120),
        [sig(31)]: nativeDeposit(110),
        [sig(33)]: tokenDeposit(115),
      },
      tokenAccounts: { [WALLET]: [WALLET_ATA] },
    };
    const net = fakeNode(ledger);
    const previous = encodeCursor({ height: 100n, sigs: { [WALLET]: sig(12), [WALLET_ATA]: sig(21) } });

    const result = await driver().scanDeposits(WALLET, previous, 130n);

    expect(result.deposits.map((d) => [d.txHash, d.logIndex, d.asset, d.amount, d.from, d.height])).toEqual([
      [sig(31), -1, "native", BigInt(sol(2)), SENDER, 110n],
      [sig(33), 2, USDC, 250n, SENDER, 115n],
    ]);
    // The tx hit by both addresses is fetched once, the failed one never, the one above toHeight not yet.
    expect(
      net
        .calls("getTransaction")
        .map((c) => c.params[0])
        .sort(),
    ).toEqual([sig(31), sig(32), sig(33)].sort());
    expect(net.calls("getTransaction")[0]!.params[1]).toMatchObject({ encoding: "jsonParsed", maxSupportedTransactionVersion: 1 });
    // Listing resumed after the stored signatures.
    const listings = net.calls("getSignaturesForAddress").map((c) => [c.params[0], (c.params[1] as { until?: string }).until]);
    expect(listings).toEqual(
      expect.arrayContaining([
        [WALLET, sig(12)],
        [WALLET_ATA, sig(21)],
      ]),
    );
    // The cursor stops at the newest settled signature, so the tx at slot 140 is picked up by the next scan.
    expect(decodeCursor(result.cursor)).toEqual({ height: 130n, sigs: { [WALLET]: sig(32), [WALLET_ATA]: sig(32) } });

    const next = await driver().scanDeposits(WALLET, result.cursor, 150n);
    expect(next.deposits.map((d) => [d.txHash, d.amount])).toEqual([[sig(40), BigInt(sol(2))]]);
    expect(decodeCursor(next.cursor).sigs[WALLET]).toBe(sig(40));
  });

  it("returns the same deposits in the same order for the same range", async () => {
    const ledger: Ledger = {
      sigs: { [WALLET]: [sigInfo(sig(31), 110)], [WALLET_ATA]: [sigInfo(sig(33), 115), sigInfo(sig(35), 111)] },
      txs: { [sig(31)]: nativeDeposit(110), [sig(33)]: tokenDeposit(115), [sig(35)]: tokenDeposit(111, 7) },
      tokenAccounts: { [WALLET]: [WALLET_ATA] },
    };
    fakeNode(ledger);
    const previous = encodeCursor({ height: 100n, sigs: {} });
    const a = await driver().scanDeposits(WALLET, previous, 130n);
    const b = await driver().scanDeposits(WALLET, previous, 130n);
    expect(a).toEqual(b);
    expect(a.deposits.map((d) => d.height)).toEqual([110n, 111n, 115n]);
  });

  it("scans a token account opened since the last scan only above the previous height", async () => {
    const NEW_ATA = addr(6);
    const ledger: Ledger = {
      sigs: {
        [WALLET]: [sigInfo(sig(12), 95)],
        [NEW_ATA]: [sigInfo(sig(51), 115), sigInfo(sig(50), 60)],
      },
      txs: { [sig(51)]: tokenDepositTo(NEW_ATA, 115), [sig(50)]: tokenDepositTo(NEW_ATA, 60) },
      tokenAccounts: { [WALLET]: [NEW_ATA] },
    };
    fakeNode(ledger);
    const previous = encodeCursor({ height: 100n, sigs: { [WALLET]: sig(12) } });

    const result = await driver().scanDeposits(WALLET, previous, 130n);

    expect(result.deposits.map((d) => d.txHash)).toEqual([sig(51)]);
    expect(decodeCursor(result.cursor).sigs).toEqual({ [WALLET]: sig(12), [NEW_ATA]: sig(51) });
  });

  it("pages through more than 1000 new signatures, oldest deposit included", async () => {
    const failed = Array.from({ length: 1000 }, (_, i) => sigInfo(sig(1000 + i), 2000 - i, "Failed"));
    const ledger: Ledger = {
      sigs: { [WALLET]: [...failed, sigInfo(sig(31), 110), sigInfo(sig(12), 95)] },
      txs: { [sig(31)]: nativeDeposit(110) },
      tokenAccounts: {},
    };
    const net = fakeNode(ledger);
    const previous = encodeCursor({ height: 100n, sigs: { [WALLET]: sig(12) } });

    const result = await driver().scanDeposits(WALLET, previous, 5000n);

    expect(result.deposits.map((d) => d.txHash)).toEqual([sig(31)]);
    const pages = net.calls("getSignaturesForAddress").map((c) => c.params[1] as { before?: string; limit: number });
    expect(pages).toHaveLength(2);
    expect(pages[0]!.limit).toBe(1000);
    expect(pages[1]!.before).toBe(sig(1999));
    expect(decodeCursor(result.cursor).sigs[WALLET]).toBe(sig(1000));
  });

  it("a listed transaction no node returns yet doesn't stop the scan: it is asked for again later, and its deposit found then", async () => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ["Date"] });
    const ledger: Ledger = { sigs: { [WALLET]: [sigInfo(sig(31), 110)] }, txs: { [sig(31)]: null }, tokenAccounts: {} };
    const net = fakeNode(ledger);
    const first = await driver().scanDeposits(WALLET, encodeCursor({ height: 100n, sigs: {} }), 130n);
    expect(first.deposits).toEqual([]);
    const cursor = decodeCursor(first.cursor);
    expect(cursor.sigs[WALLET]).toBe(sig(31)); // the scan moved on
    expect(cursor.retry?.[sig(31)]).toMatchObject({ slot: "110", attempts: 1, nextAt: 1_030_000 });

    // Before its wait is over it isn't asked for (no tight loop on the same transaction).
    const fetches = () => net.calls("getTransaction").length;
    const before = fetches();
    const waiting = await driver().scanDeposits(WALLET, first.cursor, 130n);
    expect(fetches()).toBe(before);
    expect(decodeCursor(waiting.cursor).retry?.[sig(31)]?.attempts).toBe(1);

    // Later the node has it: the deposit is found and the retry is gone.
    vi.setSystemTime(1_030_001);
    ledger.txs[sig(31)] = nativeDeposit(110);
    const later = await driver().scanDeposits(WALLET, waiting.cursor, 130n);
    expect(later.deposits.map((d) => d.txHash)).toEqual([sig(31)]);
    expect(decodeCursor(later.cursor).retry).toBeUndefined();
    vi.useRealTimers();
  });

  it("does not move the cursor when nothing is new", async () => {
    fakeNode({ sigs: { [WALLET]: [sigInfo(sig(12), 95)] }, txs: {}, tokenAccounts: {} });
    const previous = encodeCursor({ height: 100n, sigs: { [WALLET]: sig(12) } });
    const result = await driver().scanDeposits(WALLET, previous, 110n);
    expect(result.deposits).toEqual([]);
    expect(decodeCursor(result.cursor)).toEqual({ height: 110n, sigs: { [WALLET]: sig(12) } });
  });

  it("rejects an invalid wallet and a cursor it did not write", async () => {
    fakeNode({ sigs: {}, txs: {}, tokenAccounts: {} });
    await expect(driver().scanDeposits("0x123", null, 1n)).rejects.toThrow(/Invalid Solana address/);
    await expect(driver().scanDeposits(WALLET, "garbage", 1n)).rejects.toThrow(/cursor/);
  });
});

function tokenDepositTo(account: string, slot: number) {
  return parsedTx({
    slot,
    signers: [SENDER],
    others: [SENDER_ATA, account],
    pre: [sol(1), 1, 1],
    post: [sol(1) - 5000, 1, 1],
    preTokens: [{ accountIndex: 1, mint: JUP, owner: SENDER, amount: 500 }],
    postTokens: [
      { accountIndex: 1, mint: JUP, owner: SENDER, amount: 400 },
      { accountIndex: 2, mint: JUP, owner: WALLET, amount: 100 },
    ],
  });
}

describe("getScannedBalance: what of a balance the scan has seen", () => {
  const OLD = sig(20);
  /** A node at `slot` where the wallet holds `amount` USDC in one account, with these signatures on it. */
  function holding(amount: bigint, slot: number, sigs: ReturnType<typeof sigInfo>[], floors: unknown[] = [100]) {
    return mockNetwork({
      rpc: {
        getTokenAccountsByOwner: ([, , config]) => ({
          ...(expect(floors).toContain((config as { minContextSlot?: number }).minContextSlot), {}), // nor a balance older than the scan
          context: { slot },
          value: [
            {
              pubkey: WALLET_ATA,
              account: {
                data: {
                  program: "spl-token",
                  parsed: { type: "account", info: { mint: USDC, owner: WALLET, tokenAmount: { amount: amount.toString(), decimals: 6 } } },
                  space: 165,
                },
                executable: false,
                lamports: 2039280,
                owner: TOKEN_PROGRAM,
                rentEpoch: 0,
                space: 165,
              },
            },
          ],
        }),
        getSignaturesForAddress: ([, config]) => {
          const { until, minContextSlot } = config as { until?: string; minContextSlot?: number };
          expect(minContextSlot).toBe(slot); // never the list of a node older than the balance
          const stop = sigs.findIndex((s) => s.signature === until);
          return stop < 0 ? sigs : sigs.slice(0, stop);
        },
      },
    });
  }
  const at = (more: Partial<Parameters<typeof encodeCursor>[0]> = {}) => ({
    cursor: encodeCursor({ height: 100n, sigs: { [WALLET_ATA]: OLD }, ...more }),
    probe: null,
  });
  const seen = (balance: bigint, where = at()) => driver().getScannedBalance(WALLET, USDC, where, [WALLET], balance);

  it("all of it when nothing touched the accounts since; a failed transaction moved nothing", async () => {
    holding(10n, 200, [{ ...sigInfo(sig(21), 150), err: { InstructionError: [0, "Custom"] } } as never, sigInfo(OLD, 90)]);
    expect(await seen(10n)).toBe(10n);
  });

  it("can't be told when a transaction came after the scan", async () => {
    holding(20n, 200, [sigInfo(sig(21), 150), sigInfo(OLD, 90)]);
    expect(await seen(20n)).toBeNull();
  });

  it("can't be told on an account the scan never saw, or when the wallet holds another amount by now", async () => {
    holding(10n, 200, [sigInfo(sig(21), 150)]);
    expect(await seen(10n, at({ sigs: {} }))).toBeNull();
    holding(10n, 200, [sigInfo(OLD, 90)]);
    expect(await seen(9n)).toBeNull();
  });

  it("can't be told when the scan is old and the node's list ends before reaching back to it", async () => {
    const later = 100 + 1_000_000;
    holding(10n, later, []);
    expect(await seen(10n, at({ sigs: {} }))).toBeNull();
    holding(10n, later, [sigInfo(sig(18), 90)]);
    expect(await seen(10n, at({ sigs: {} }))).toBe(10n);
  });

  it("can't be told while the scan still waits for a transaction, or for older blocks", async () => {
    holding(10n, 200, [sigInfo(OLD, 90)]);
    expect(await seen(10n, at({ retry: { [sig(19)]: { slot: "80", attempts: 1, nextAt: 0 } } }))).toBeNull();
    expect(await seen(10n, at({ gap: { tries: 1, nextAt: 0 } }))).toBeNull();
  });

  it("no longer waits for one nobody returned for longer than a deposit may be old: found later, it would not be invested", async () => {
    holding(10n, 200, [sigInfo(OLD, 90)]);
    const day = 86_400_000;
    const waiting = (since?: number) => ({
      ...at({ retry: { [sig(19)]: { slot: "80", attempts: 9, nextAt: 0, ...(since === undefined ? {} : { since }) } } }),
      maxAgeMs: day,
    });
    expect(await seen(10n, waiting(Date.now() - day - 1000))).toBe(10n);
    expect(await seen(10n, waiting(Date.now() - day + 60_000))).toBeNull();
    expect(await seen(10n, waiting())).toBeNull();
  });

  it("asks no node behind the one the balance was read from: a deposit on it would stay hidden", async () => {
    const d = driver();
    holding(10n, 300, [sigInfo(OLD, 90)], [undefined]);
    expect(await d.getBalance(WALLET, USDC)).toBe(10n);
    holding(10n, 300, [sigInfo(OLD, 90)], [300]);
    expect(await d.getScannedBalance(WALLET, USDC, at(), [WALLET], 10n)).toBe(10n);
  });

  it("costs two requests per asset, whatever else the wallet holds", async () => {
    const asked = holding(10n, 200, [sigInfo(OLD, 90)]);
    await seen(10n, at({ sigs: Object.fromEntries([[WALLET_ATA, OLD], ...Array.from({ length: 5 }, (_, i) => [sig(40 + i), OLD])]) }));
    expect(asked.rpcCalls.length).toBe(2);
  });
});
