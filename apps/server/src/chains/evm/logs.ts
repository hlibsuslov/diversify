import { BaseError, HttpRequestError, LimitExceededRpcError, RpcRequestError, createPublicClient, http, type Address, type Log } from "viem";
import { transferEvent } from "./abis.ts";
import { VIEM_CHAINS } from "./client.ts";
import type { EvmChainKey } from "./dexes.ts";
import { errorText, rpcReason } from "./errors.ts";

/** No configured node keeps the logs of these blocks any more (or none without a paid plan): a fact about the range, not an outage. */
export class LogsGoneError extends Error {
  constructor(cause: unknown) {
    super(rpcReason(cause), { cause });
    this.name = "LogsGoneError";
  }
}

/** The nodes that can answer take shorter ranges only: at most `span` blocks at a time, from now on. */
export class LogRangeError extends Error {
  readonly span: bigint;
  constructor(span: bigint) {
    super(`Transfer logs are served ${span} blocks at a time`);
    this.name = "LogRangeError";
    this.span = span;
  }
}

/**
 * How public nodes refuse eth_getLogs, measured 2026-12-22 with a dummy address: publicnode keeps about 10,000 blocks and answers 403
 * "Archive requests require a personal token" before them, answers for every token only in a single block and otherwise wants the tokens
 * named ("Please specify an address in your request"), drpc "ranges over 100 blocks are not supported", 1rpc "limited to 0 - 50
 * blocks range", bsc-dataseed -32005 "limit exceeded" to every query, meowrpc "The method eth_getLogs is not supported".
 *
 * GONE lets the scan leave blocks out for good, so it takes only words that say the node doesn't keep them: an archive in trouble
 * ("archive backend unavailable") is an outage, and asked again.
 */
const BUSY = /rate limit|too many requests|per second|daily|quota|capacity|compute units|temporar|try again|time(d )?.?out|overload|maintenance/;
const GONE =
  /archive requests? requires?|requires? (an? )?archive|archive \w+ (is |are )?(required|not (enabled|supported|included))|prun|missing trie node|histor\w* .*(not available|expired)|older than|too old/;
const TOO_WIDE = /range|limit exceeded|exceeds? .*limit|limited to|too many (results|logs)|returned more than|response size|more than \d+/;
/**
 * The logs of a node can be a block behind its own head: publicnode, 2026-12-22, one read in six at the head, "block range extends beyond
 * current head block: requested N, head M" with code -32602. The range is fine, the node is asked again.
 */
const BEHIND = /beyond .*head/;
const BEHIND_FOR_MS = 500;
const NEEDS_TOKENS = /specify an address|address filter/;
const UNSUPPORTED = /method .*(not (supported|found|available|exist)|does not exist|disabled)/;

type Refusal = "gone" | "too_wide" | "unsupported" | "outage";
function refusalOf(err: unknown): Refusal {
  const said = errorText(err);
  // A failing server proves nothing, whatever its body says: viem reports a page as HttpRequestError and a JSON-RPC answer as
  // RpcRequestError, each with the HTTP status. A page without a status is a connection that broke.
  const http = err instanceof BaseError ? err.walk((e) => e instanceof HttpRequestError || e instanceof RpcRequestError) : null;
  if (http instanceof HttpRequestError || http instanceof RpcRequestError) {
    const status = http.status ?? (http instanceof HttpRequestError ? 500 : 200);
    if (status >= 500 || status === 408 || status === 429) return "outage";
  }
  if (BUSY.test(said) || BEHIND.test(said)) return "outage";
  if (UNSUPPORTED.test(said)) return "unsupported";
  if (GONE.test(said)) return "gone";
  return err instanceof LimitExceededRpcError || TOO_WIDE.test(said) ? "too_wide" : "outage";
}

/** A node that serves no logs at all, or only short ranges, is tried in full again after this long: a plan or a node behind the URL can change. */
const REFUSED_FOR_MS = 60 * 60_000;

type TransferLog = Log<bigint, number, false>;

interface LogNode {
  getLogs(address: Address[] | undefined, wallet: Address, fromBlock: bigint, toBlock: bigint): Promise<TransferLog[]>;
  /** Only answers queries that name the token contracts (many public nodes). */
  filtered: boolean;
  /** It answered a range for every token (one block proves nothing: publicnode's nodes do that and refuse two): what a filtered answer leaves out can be had from it. */
  full: boolean;
  /** Widest range it is known to accept; null until it refused one. */
  span: bigint | null;
  spanAt: number;
  refusedAt: number | null;
  /** It answered a log query before: a refusal is then a bad moment of it, never a reason to leave it out. */
  serves: boolean;
  /** The highest block it is known to have. A node behind the range would answer "nothing there" for blocks it has not seen. */
  head: bigint;
  getHead(): Promise<bigint>;
}

const spanOf = (n: LogNode): bigint | null => (Date.now() - n.spanAt < REFUSED_FOR_MS ? n.span : null);

/**
 * Transfer logs to a wallet, asked of each node by itself: nodes differ in what they serve, and viem's fallback reports the last one's
 * error, which for logs is often a node that could never answer.
 */
export class TransferLogs {
  private readonly nodes: LogNode[];
  private readonly watched: () => Address[];

  constructor(chain: EvmChainKey, rpcUrls: readonly string[], watched: () => Address[]) {
    this.watched = watched;
    this.nodes = rpcUrls.map((url) => {
      const client = createPublicClient({ chain: VIEM_CHAINS[chain], transport: http(url, { retryCount: 1 }) });
      return {
        getLogs: (address, wallet, fromBlock, toBlock) => client.getLogs({ address, event: transferEvent, args: { to: wallet }, fromBlock, toBlock }),
        filtered: false,
        full: false,
        span: null,
        spanAt: 0,
        refusedAt: null,
        serves: false,
        head: 0n,
        getHead: () => client.getBlockNumber({ cacheTime: 0 }),
      };
    });
  }

  /** The head, of the first node that has one; remembered, so that reading logs up to it asks that node for nothing more. */
  async getHead(): Promise<bigint> {
    let failure: unknown;
    for (const node of this.nodes)
      try {
        node.head = await node.getHead();
        return node.head;
      } catch (err) {
        failure ??= err;
      }
    throw failure;
  }

  /** The highest block any node has: one that lags must not decide what "now" is. */
  async highest(): Promise<bigint> {
    const heads = await Promise.allSettled(this.nodes.map((n) => n.getHead()));
    return heads.reduce((max, h) => (h.status === "fulfilled" && h.value > max ? h.value : max), 0n);
  }

  /** The widest range the nodes that serve logs are known to accept, or null if none refused one. */
  get span(): bigint | null {
    const spans = this.nodes.filter((n) => n.refusedAt === null).map(spanOf);
    return spans.length === 0 || spans.includes(null) ? null : spans.reduce((a, b) => (b! > a! ? b : a), 0n);
  }

  /**
   * The logs of one range. The nodes that answer for every token come before those that answer only for the watched ones, whose answer
   * counts when none is known to have the rest: while all that are fail, the range is read later. Throws LogRangeError when the range
   * must be asked in shorter pieces. `token` is named besides the watched ones.
   */
  async read(wallet: Address, from: bigint, to: bigint, token?: Address): Promise<TransferLog[]> {
    let gone: unknown;
    let outage: unknown;
    let shorter: LogRangeError | undefined;
    let watchedOnly: TransferLog[] | undefined;
    let full: unknown; // why a node that has every token didn't answer: a range that is too long, before anything else
    for (const node of [...this.nodes.filter((n) => !n.filtered), ...this.nodes.filter((n) => n.filtered)]) {
      if (node.refusedAt !== null && Date.now() - node.refusedAt < REFUSED_FOR_MS) continue;
      if (node.filtered && (watchedOnly || full)) continue;
      try {
        const logs = await this.readFrom(node, wallet, from, to, token);
        if (!node.filtered) return logs;
        watchedOnly ??= logs;
      } catch (err) {
        const refusal = refusalOf(err);
        if (err instanceof LogRangeError) shorter = !shorter || err.span > shorter.span ? err : shorter;
        else if (refusal === "gone") gone ??= err;
        else if (refusal === "outage" || node.serves) outage ??= err;
        else node.refusedAt = Date.now(); // it refused one block, or the method itself
        // One block proves nothing of an unknown node (see `full`), so it is not worth cutting the range down to that.
        if (err instanceof LogRangeError) {
          if ((node.full || (!node.filtered && err.span > 1n)) && !(full instanceof LogRangeError && full.span >= err.span)) full = err;
        } else if (node.full && refusal !== "gone") full ??= err;
      }
    }
    if (full instanceof LogRangeError) throw full;
    if (full) throw new Error(rpcReason(full), { cause: full });
    if (watchedOnly) return watchedOnly;
    if (shorter) throw shorter;
    // While a node that may keep them is down, nobody can say the logs are gone.
    if (outage) throw new Error(rpcReason(outage), { cause: outage });
    if (gone) throw new LogsGoneError(gone);
    for (const node of this.nodes) node.refusedAt = null; // there is no other to ask: all of them again next time
    throw new Error("No configured node serves token transfer logs, so token deposits can't be seen: add another RPC endpoint in Settings › Networks & keys");
  }

  private async readFrom(node: LogNode, wallet: Address, from: bigint, to: bigint, token?: Address): Promise<TransferLog[]> {
    const blocks = to - from + 1n;
    const span = spanOf(node);
    if (span !== null && blocks > span) throw new LogRangeError(span);
    try {
      if (node.head < to) node.head = await node.getHead();
      if (node.head < to) throw new Error(`The node is at block ${node.head}, behind ${to}`);
      const logs = await this.ask(node, wallet, from, to, token).catch(async (err: unknown) => {
        if (!BEHIND.test(errorText(err))) throw err;
        await new Promise((resolve) => setTimeout(resolve, BEHIND_FOR_MS));
        return this.ask(node, wallet, from, to, token);
      });
      // Of a block being replaced, or not of what was asked: nothing in such an answer is believed.
      if (logs.some((l) => l.removed || l.blockNumber < from || l.blockNumber > to)) throw new Error("The node's logs are not of the blocks asked for");
      node.refusedAt = null;
      node.serves = true;
      return logs;
    } catch (err) {
      if (blocks === 1n || refusalOf(err) !== "too_wide") throw err;
      // A node that serves no logs says the same of one block: that shows here, before the range is cut down to nothing.
      await this.ask(node, wallet, to, to);
      const half = blocks / 2n;
      const known = spanOf(node); // other pages were asked meanwhile
      if (known !== null && known <= half) throw new LogRangeError(known);
      node.span = half;
      node.spanAt = Date.now();
      throw new LogRangeError(half);
    }
  }

  /**
   * Many public nodes reject a query without a contract filter. A node that does is asked for the watched tokens only (stablecoins,
   * wrapped native, the strategies' trigger tokens), so their deposits are still seen; the others keep the catch-all query.
   */
  private async ask(node: LogNode, wallet: Address, from: bigint, to: bigint, token?: Address): Promise<TransferLog[]> {
    if (!node.filtered) {
      try {
        const logs = await node.getLogs(undefined, wallet, from, to);
        node.full ||= to > from;
        return logs;
      } catch (err) {
        const refusal = refusalOf(err);
        if (refusal === "gone" || refusal === "unsupported" || BEHIND.test(errorText(err))) throw err;
        if (NEEDS_TOKENS.test(errorText(err))) node.full = false;
        else if (node.full) throw err;
        // Which of the two is wrong, the missing filter or the range, shows when the filtered query answers or not.
      }
    }
    const logs = await node.getLogs(token ? [...this.watched(), token] : this.watched(), wallet, from, to);
    node.filtered = true;
    return logs;
  }
}
