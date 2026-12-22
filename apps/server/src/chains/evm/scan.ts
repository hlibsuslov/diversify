import type { DetectedDeposit, ScanDepositsOptions, ScanResult } from "../types.ts";
import { LogRangeError, LogsGoneError } from "./logs.ts";
import { mapLimit } from "./util.ts";

/** An ERC-20 Transfer(from, to = wallet, value) log, already reduced to what the scanner needs. */
export interface ScanLog {
  token: string;
  txHash: string;
  logIndex: number;
  blockNumber: bigint;
  from: string;
  amount: bigint;
}

export interface ScanTx {
  hash: string;
  from: string;
  to: string | null;
  value: bigint;
}

/** The few RPC reads the scanner needs; the driver adapts a viem client to this, tests fake it. */
export interface ScanSource {
  /** ERC-20 Transfer logs to `wallet` from any contract in [fromBlock, toBlock] (no address filter). LogsGoneError: no node keeps them; LogRangeError: ask shorter ranges. `token`: its transfers must be among them, watched or not. */
  getTransferLogs(wallet: string, fromBlock: bigint, toBlock: bigint, token?: string): Promise<ScanLog[]>;
  /** Optional: the widest log range the nodes are known to accept, null if none was refused. */
  logSpan?(): bigint | null;
  /** Optional: what the wallet holds at a block of every token whose deposits count (null: that token could not be read). */
  getTokenBalances?(wallet: string, blockNumber: bigint): Promise<Map<string, bigint | null>>;
  getBlockWithTxs(blockNumber: bigint): Promise<{ timestamp: bigint; transactions: ScanTx[] }>;
  getBlockTimestamp(blockNumber: bigint): Promise<bigint>;
  /** Sender and recipient of a transaction (`to` is null for contract creations). */
  getTx(hash: string): Promise<{ from: string; to: string | null }>;
  getTxSucceeded(hash: string): Promise<boolean>;
  /**
   * Optional: the wallet's coin balance and nonce at a block, and (with `code`) whether it is a plain account without code.
   * Lets the scan prove that no coin arrived in a range without reading its blocks. May throw (state of old blocks is pruned).
   */
  getAccountState?(wallet: string, blockNumber: bigint, opts: { code: boolean }): Promise<AccountState>;
}

export interface AccountState {
  balance: bigint;
  nonce: number;
  /** No contract code at the address. Only read when asked for. */
  plain: boolean | null;
}

/** What the scan remembers about a wallet at a block: enough to prove the next range had no incoming coin. */
interface Probe {
  height: bigint;
  balance: bigint;
  nonce: number;
}

/** Stored instead of a probe for a wallet that has code: it is never probed, so its state is not read again on every scan. */
const CONTRACT = "contract";
const encodeProbe = (p: Probe): string => `${p.height}:${p.balance}:${p.nonce}`;
function decodeProbe(text: string | null | undefined): Probe | null {
  const m = /^(\d+):(\d+):(\d+)$/.exec(text ?? "");
  return m ? { height: BigInt(m[1]!), balance: BigInt(m[2]!), nonce: Number(m[3]) } : null;
}

export interface ScanOptions {
  scanNative: boolean;
  /** Max block range of one eth_getLogs request. */
  maxLogBlocks: number;
  /** Max blocks fetched with full transactions per scanDeposits call (also caps the token range then). */
  maxNativeBlocks: number;
}

/**
 * Kept behind the probe while the token logs are read further than the blocks: past logs no node keeps, they are read up to the safe
 * height at once (the nodes' window moves on), and the coin's blocks follow at their own pace.
 */
const TOKENS_READ_TO = /\|tokens:(\d+)$/;

/** The coin and nonce of a plain account at the cursor, if they were read. */
export function baselineOf(at: { cursor: string; probe?: string | null }): Probe | null {
  const probe = decodeProbe(at.probe?.replace(TOKENS_READ_TO, ""));
  return probe && probe.height === BigInt(at.cursor) ? probe : null;
}

/** The last block whose token logs were read: the cursor, or further. */
export function tokensReadTo(at: { cursor: string; probe?: string | null }): bigint {
  const [last, ahead] = [BigInt(at.cursor), BigInt(TOKENS_READ_TO.exec(at.probe ?? "")?.[1] ?? 0)];
  return ahead > last ? ahead : last;
}

/** Ranges of token logs read by one scan; finding a node's range limit or the oldest block it keeps takes a few single requests more. */
const LOG_REQUESTS_PER_SCAN = 50;
const LOOKUP_CONCURRENCY = 8;
const LOG_CONCURRENCY = 4;

/**
 * Deposits to `wallet` in (fromCursor, toHeight], at most one capped slice per call. The returned cursor is
 * the last block fully covered; the engine calls again to catch up.
 *
 * Our own activity is NOT a deposit, or the engine would buy again with what it just bought (a buy loop):
 * - a transfer inside a transaction sent by the wallet itself or by an address in `opts.ignoreSenders`
 *   (custodial: our swap, sent by the wallet; vault mode: swap and wrapNative, sent by the operator);
 * - a transfer inside a transaction addressed to the wallet. A wallet that receives calls is a contract (a vault),
 *   so those are its own functions executing; real token deposits go through the token contract, not the vault;
 * - a native transfer sent by the wallet itself or by an ignored sender.
 */
export async function scanDeposits(
  source: ScanSource,
  options: ScanOptions,
  wallet: string,
  fromCursor: string | null,
  toHeight: bigint,
  opts?: ScanDepositsOptions,
): Promise<ScanResult> {
  if (fromCursor === null) {
    const first = options.scanNative && source.getAccountState ? await baselineAt(source, wallet.toLowerCase(), toHeight) : null;
    return { deposits: [], cursor: toHeight.toString(), ...(first ? { probe: first } : {}) };
  }
  if (!/^\d+$/.test(fromCursor)) throw new Error(`Invalid EVM scan cursor: ${fromCursor}`);

  const self = wallet.toLowerCase();
  const ignored = new Set([self, ...(opts?.ignoreSenders ?? []).map((a) => a.toLowerCase())]);
  const last = BigInt(fromCursor);
  if (last >= toHeight) return { deposits: [], cursor: fromCursor, ...(opts?.probe ? { probe: opts.probe } : {}) };

  const start = last + 1n;
  const accepted = source.logSpan?.() ?? null;
  const chunk = accepted !== null && accepted < BigInt(options.maxLogBlocks) ? accepted : BigInt(options.maxLogBlocks);
  const logSpan = chunk * BigInt(LOG_REQUESTS_PER_SCAN);
  const capped = (span: bigint, from = start) => (from + span - 1n < toHeight ? from + span - 1n : toHeight);
  const ahead = tokensReadTo({ cursor: fromCursor, probe: opts?.probe });
  const tokensRead = ahead > last ? ahead : null;
  const stored = opts?.probe?.replace(TOKENS_READ_TO, "");

  // Coin deposits are found by reading every block, which is by far the most expensive part of a scan (a BNB Chain block is
  // ~200 KB, one every 0.45 s). If the wallet's balance and nonce now are what they were at the cursor and it is a plain
  // account, nothing can have arrived since: a transfer in raises the balance, and only a transaction the wallet itself
  // sends (which raises its nonce) could take it back out. Then the blocks are not read, and the range may be as wide as the
  // token logs allow (a day of downtime is a handful of calls). The state is asked for at the safe height, which nodes still
  // serve; old blocks' state is pruned. Any doubt (state unavailable, balance or nonce moved, a contract) reads the blocks.
  let end = capped(options.scanNative ? BigInt(options.maxNativeBlocks) : logSpan);
  let skipBlocks = false;
  let probe: string | null = null;
  const probing = options.scanNative && source.getAccountState !== undefined;
  const baseline = probing ? decodeProbe(stored) : null;
  if (probing) {
    // The shortcut only skips the block reads for coin: the token logs below are always read for the whole range.
    if (baseline && (await isQuiet(source, self, last, toHeight, baseline))) {
      skipBlocks = true;
      end = capped(logSpan);
    }
  }

  const txs = new Map<string, Promise<{ from: string; to: string | null }>>();
  const txOf = (hash: string): Promise<{ from: string; to: string | null }> => {
    let tx = txs.get(hash);
    if (!tx) {
      tx = source.getTx(hash).then((t) => ({ from: t.from.toLowerCase(), to: t.to === null ? null : t.to.toLowerCase() }));
      txs.set(hash, tx);
    }
    return tx;
  };

  const tokensFrom = (tokensRead ?? last) + 1n;
  let read: LogsRead;
  let unchecked: ScanResult["unchecked"];
  if (tokensFrom > toHeight) read = { from: tokensFrom, to: tokensFrom - 1n, logs: [] };
  else
    try {
      read = await readLogs(source, self, tokensFrom, tokensRead === null ? end : toHeight, chunk);
    } catch (err) {
      if (!(err instanceof LogsGoneError)) throw err;
      read = await readWhatIsLeft(source, self, tokensFrom, toHeight, chunk, err);
      unchecked = { from: tokensFrom, to: read.from - 1n };
    }
  const { logs, to: tokensTo } = read;
  // Only at the tip, where the logs were read to and the nodes may still keep the state: a transfer after it is in neither, and the next
  // scan finds it. Not read that far (short ranges), or without that state, nothing is compared now: the scan never waits for it.
  const balances = (unchecked || opts?.compare) && tokensTo === toHeight ? await source.getTokenBalances?.(self, toHeight).catch(() => undefined) : undefined;
  // The cursor never passes a block whose token logs were not read; with no blocks to follow it goes as far as they were.
  if (skipBlocks || !options.scanNative || tokensTo < end) end = tokensTo < toHeight ? tokensTo : toHeight;
  if (skipBlocks && baseline) {
    // Nothing moved up to toHeight, so the state at any earlier point is the baseline's: no read needed for the new one.
    probe = encodeProbe({ ...baseline, height: end });
  }

  const timestamps = new Map<bigint, Promise<number>>();
  const timestampOf = (block: bigint): Promise<number> => {
    let ts = timestamps.get(block);
    if (!ts) {
      ts = source.getBlockTimestamp(block).then((seconds) => Number(seconds) * 1000);
      timestamps.set(block, ts);
    }
    return ts;
  };

  const deposits: DetectedDeposit[] = [];

  const tokenDeposits = await mapLimit(logs, LOOKUP_CONCURRENCY, async (log): Promise<DetectedDeposit | null> => {
    if (log.amount <= 0n || log.from.toLowerCase() === self) return null;
    const tx = await txOf(log.txHash);
    if (ignored.has(tx.from) || tx.to === self) return null;
    return {
      txHash: log.txHash.toLowerCase(),
      logIndex: log.logIndex,
      asset: log.token.toLowerCase(),
      amount: log.amount,
      from: log.from.toLowerCase(),
      height: log.blockNumber,
      timestamp: await timestampOf(log.blockNumber),
    };
  });
  for (const deposit of tokenDeposits) if (deposit) deposits.push(deposit);

  // Coin that arrived through visible top-level transactions in this range, deposits or ignored senders alike.
  let received = 0n;
  if (options.scanNative && !skipBlocks) {
    const heights: bigint[] = [];
    for (let h = start; h <= end; h++) heights.push(h);

    const perBlock = await mapLimit(heights, LOOKUP_CONCURRENCY, async (height) => {
      const block = await source.getBlockWithTxs(height);
      const hits = block.transactions.filter((t) => t.to !== null && t.to.toLowerCase() === self && t.value > 0n && t.from.toLowerCase() !== self);
      return hits.map((t) => ({ tx: t, height, timestamp: Number(block.timestamp) * 1000 }));
    });

    const confirmed = await mapLimit(perBlock.flat(), LOOKUP_CONCURRENCY, async (hit) => ((await source.getTxSucceeded(hit.tx.hash)) ? hit : null));
    for (const hit of confirmed) {
      if (!hit) continue;
      received += hit.tx.value;
      if (ignored.has(hit.tx.from.toLowerCase())) continue;
      deposits.push({
        txHash: hit.tx.hash.toLowerCase(),
        logIndex: -1,
        asset: "native",
        amount: hit.tx.value,
        from: hit.tx.from.toLowerCase(),
        height: hit.height,
        timestamp: hit.timestamp,
      });
    }
  }

  deposits.sort((a, b) => (a.height === b.height ? a.logIndex - b.logIndex : a.height < b.height ? -1 : 1));
  // The state at the new cursor becomes the baseline of the next range (after a block scan it costs a few calls once).
  let unexplained: ScanResult["unexplained"];
  if (probing && !probe) {
    if (stored === CONTRACT) probe = CONTRACT;
    else {
      const now = await stateAt(source, self, end, true);
      if (now === CONTRACT) probe = CONTRACT;
      else if (now) {
        probe = encodeProbe(now);
        unexplained = unexplainedArrival(baseline, last, now, received, end);
      }
    }
  }
  if (tokensTo > end) probe = `${probe ?? ""}|tokens:${tokensTo}`;
  return {
    deposits,
    cursor: end.toString(),
    ...(probe ? { probe } : {}),
    ...(unexplained ? { unexplained } : {}),
    ...(unchecked ? { unchecked } : {}),
    ...(balances ? { balances } : {}),
  };
}

interface LogsRead {
  /** The oldest block read; later than asked for only when the ones before it are gone. */
  from: bigint;
  /** The last block read; earlier than asked for when that would take more than LOG_REQUESTS_PER_SCAN ranges. */
  to: bigint;
  logs: ScanLog[];
}

/**
 * A wide range (a day of downtime) is up to LOG_REQUESTS_PER_SCAN log queries: a few at a time, any failure fails the whole scan. With
 * `edge` the first block is about the oldest the nodes keep: they drop more meanwhile, and what is gone by now is left out.
 */
export async function readLogs(source: ScanSource, wallet: string, start: bigint, end: bigint, widest: bigint, edge = false): Promise<LogsRead> {
  for (let chunk = widest; ; ) {
    try {
      const last = start + chunk * BigInt(LOG_REQUESTS_PER_SCAN) - 1n;
      const to = last < end ? last : end;
      const ranges: [bigint, bigint][] = [];
      for (let from = start; from <= to; from += chunk) ranges.push([from, from + chunk - 1n < to ? from + chunk - 1n : to]);
      const page = async ([from, until]: [bigint, bigint]) => {
        if (!edge) return { from, logs: await source.getTransferLogs(wallet, from, until) };
        return readFromOldest(source, wallet, from, until).catch((err: unknown) => {
          if (err instanceof LogsGoneError && until < to) return { from: until + 1n, logs: [] }; // all of it: the next page is the oldest
          throw err;
        });
      };
      // The oldest page by itself: it shows how wide a range the nodes take.
      const first = edge ? [await page(ranges[0]!)] : [];
      const pages = [...first, ...(await mapLimit(ranges.slice(first.length), LOG_CONCURRENCY, page))];
      // Read from the last page that begins later than asked for: the blocks before it are not all there.
      const oldest = pages.reduce((at, p, i) => (p.from > ranges[i]![0] ? p.from : at), start);
      return { from: oldest, to, logs: pages.flatMap((p) => p.logs).filter((l) => l.blockNumber >= oldest) };
    } catch (err) {
      if (!(err instanceof LogRangeError) || err.span >= chunk) throw err;
      chunk = err.span;
    }
  }
}

/** The logs of a range whose first blocks may be gone, newest half first: a block is left out only if it, or one after it, was refused. */
async function readFromOldest(source: ScanSource, wallet: string, from: bigint, to: bigint): Promise<{ from: bigint; logs: ScanLog[] }> {
  try {
    return { from, logs: await source.getTransferLogs(wallet, from, to) };
  } catch (err) {
    if (!(err instanceof LogsGoneError) || from === to) throw err;
  }
  const middle = (from + to) / 2n + 1n;
  const upper = await readFromOldest(source, wallet, middle, to);
  if (upper.from > middle) return upper;
  try {
    const lower = await readFromOldest(source, wallet, from, middle - 1n);
    return { from: lower.from, logs: [...lower.logs, ...upper.logs] };
  } catch (err) {
    if (err instanceof LogsGoneError) return upper;
    throw err;
  }
}

/** The logs from the oldest block a node still answers for towards `to`, when those of `from` are gone. Throws when no block is left. */
async function readWhatIsLeft(source: ScanSource, wallet: string, from: bigint, to: bigint, chunk: bigint, gone: LogsGoneError): Promise<LogsRead> {
  const readable = async (block: bigint): Promise<boolean> => {
    try {
      await source.getTransferLogs(wallet, block, block);
      return true;
    } catch (err) {
      if (err instanceof LogsGoneError) return false;
      throw err;
    }
  };
  // Nodes that answer for the first block after all refused something else: the next scan asks again.
  if (!(await readable(to)) || (await readable(from))) throw gone;
  let low = from;
  let edge = to;
  while (edge - low > 1n) {
    const middle = (low + edge) / 2n;
    if (await readable(middle)) edge = middle;
    else low = middle;
  }
  // The nodes drop blocks meanwhile (a BNB Chain block is 0.45 s), so what was the oldest may be gone when it is read.
  return readLogs(source, wallet, edge, to, chunk, true);
}

/**
 * Coin the wallet gained in (last, end] beyond what its visible top-level transfers explain: an internal transfer (a
 * contract paying out, an exchange withdrawal routed through a contract) that no block's transaction list shows. It cannot be
 * told apart from a deposit here, so it is only reported, never credited. Only ranges where the nonce did not move are
 * judged: with an own transaction in the range the fee and value spent are unknown, so the balance proves nothing.
 */
function unexplainedArrival(baseline: Probe | null, last: bigint, now: Probe, received: bigint, end: bigint): { amount: bigint; height: bigint } | undefined {
  if (!baseline || baseline.height !== last || baseline.nonce !== now.nonce) return undefined;
  const amount = now.balance - baseline.balance - received;
  return amount > 0n ? { amount, height: end } : undefined;
}

/** The wallet's state at `height`: a probe for a plain account, the contract marker, or null when the node cannot say. Never throws. */
async function stateAt(source: ScanSource, wallet: string, height: bigint, code: boolean): Promise<Probe | typeof CONTRACT | null> {
  try {
    const s = await source.getAccountState!(wallet, height, { code });
    return s.plain === false ? CONTRACT : { height, balance: s.balance, nonce: s.nonce };
  } catch {
    return null;
  }
}

/** The probe to store with a cursor at `height`: the state of a plain account, the contract marker, or nothing if unreadable. */
async function baselineAt(source: ScanSource, wallet: string, height: bigint): Promise<string | null> {
  const s = await stateAt(source, wallet, height, true);
  return s === null ? null : s === CONTRACT ? CONTRACT : encodeProbe(s);
}

/**
 * True if the wallet provably received no coin in (last, toHeight]. Only the baseline stored with the cursor counts (taken
 * at exactly `last`, and being stored it belongs to a plain account); no old state is asked from the node. Contracts never
 * get a baseline: they can receive and pay out coin without their nonce moving.
 */
async function isQuiet(source: ScanSource, wallet: string, last: bigint, toHeight: bigint, baseline: Probe): Promise<boolean> {
  if (baseline.height !== last) return false;
  const now = await stateAt(source, wallet, toHeight, false);
  return now !== null && now !== CONTRACT && now.balance === baseline.balance && now.nonce === baseline.nonce;
}
