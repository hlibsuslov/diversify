import { LimitExceededRpcError, createPublicClient, http, type Address, type Log } from "viem";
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

/**
 * How public nodes refuse eth_getLogs, measured 2026-12-22 with a dummy address: publicnode keeps about 10,000 blocks and answers 403
 * "Archive requests require a personal token" before them, drpc "ranges over 100 blocks are not supported", 1rpc "limited to 0 - 50
 * blocks range", bsc-dataseed -32005 "limit exceeded" to every query, meowrpc "The method eth_getLogs is not supported".
 */
const BUSY = /rate limit|too many requests|per second|daily|quota|capacity|compute units/;
const GONE = /archive|prun|histor|missing trie node|older than|too old/;
const TOO_WIDE = /range|limit exceeded|exceeds? .*limit|limited to|too many (results|logs)|returned more than|response size|more than \d+/;
const UNSUPPORTED = /method .*(not (supported|found|available|exist)|does not exist|disabled)/;

type Refusal = "gone" | "too_wide" | "unsupported" | "outage";
function refusalOf(err: unknown): Refusal {
  const said = errorText(err);
  if (BUSY.test(said)) return "outage";
  if (UNSUPPORTED.test(said)) return "unsupported";
  if (GONE.test(said)) return "gone";
  return err instanceof LimitExceededRpcError || TOO_WIDE.test(said) ? "too_wide" : "outage";
}

/** A node that serves no logs at all is asked again after this long: a plan or a node behind the URL can change. */
const REFUSED_FOR_MS = 60 * 60_000;

type TransferLog = Log<bigint, number, false>;

interface LogNode {
  getLogs(address: Address[] | undefined, wallet: Address, fromBlock: bigint, toBlock: bigint): Promise<TransferLog[]>;
  /** Only answers queries that name the token contracts (many public nodes). */
  filtered: boolean;
  /** Widest range it is known to accept; null until it refused one. */
  span: bigint | null;
  refusedAt: number | null;
  /** It answered a log query before: a refusal is then a bad moment of it, never a reason to leave it out. */
  serves: boolean;
}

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
        span: null,
        refusedAt: null,
        serves: false,
      };
    });
  }

  /** The widest range the nodes that serve logs are known to accept, or null if none refused one. */
  get span(): bigint | null {
    const spans = this.nodes.filter((n) => n.refusedAt === null).map((n) => n.span);
    return spans.length === 0 || spans.includes(null) ? null : spans.reduce((a, b) => (b! > a! ? b : a), 0n);
  }

  async read(wallet: Address, from: bigint, to: bigint): Promise<TransferLog[]> {
    let gone: unknown;
    let outage: unknown;
    for (const node of this.nodes) {
      if (node.refusedAt !== null && Date.now() - node.refusedAt < REFUSED_FOR_MS) continue;
      try {
        return await this.readFrom(node, wallet, from, to);
      } catch (err) {
        const refusal = refusalOf(err);
        if (refusal === "gone") gone ??= err;
        else if (refusal === "outage" || node.serves) outage ??= err;
        else node.refusedAt = Date.now(); // it refused one block, or the method itself
      }
    }
    // While a node that may keep them is down, nobody can say the logs are gone.
    if (outage) throw new Error(rpcReason(outage), { cause: outage });
    if (gone) throw new LogsGoneError(gone);
    for (const node of this.nodes) node.refusedAt = null; // there is no other to ask: all of them again next time
    throw new Error("No configured node serves token transfer logs, so token deposits can't be seen: add another RPC endpoint in Settings › Data sources");
  }

  private async readFrom(node: LogNode, wallet: Address, from: bigint, to: bigint): Promise<TransferLog[]> {
    const blocks = to - from + 1n;
    if (node.span === null || blocks <= node.span) {
      try {
        const logs = await this.ask(node, wallet, from, to);
        node.refusedAt = null;
        node.serves = true;
        return logs;
      } catch (err) {
        if (blocks === 1n || refusalOf(err) !== "too_wide") throw err;
        // A node that serves no logs says the same of one block: that shows here, before the range is cut down to nothing.
        await this.ask(node, wallet, to, to);
        const half = blocks / 2n;
        node.span = node.span === null || half < node.span ? half : node.span;
      }
    }
    const out: TransferLog[] = [];
    for (let at = from; at <= to; ) {
      const end = at + node.span - 1n < to ? at + node.span - 1n : to;
      out.push(...(await this.readFrom(node, wallet, at, end)));
      at = end + 1n;
    }
    return out;
  }

  /**
   * Many public nodes reject a query without a contract filter. A node that does is asked for the watched tokens only (stablecoins,
   * wrapped native, the strategies' trigger tokens), so their deposits are still seen; the others keep the catch-all query.
   */
  private async ask(node: LogNode, wallet: Address, from: bigint, to: bigint): Promise<TransferLog[]> {
    if (!node.filtered) {
      try {
        return await node.getLogs(undefined, wallet, from, to);
      } catch (err) {
        const refusal = refusalOf(err);
        if (refusal === "gone" || refusal === "unsupported") throw err;
        // Which of the two is wrong, the missing filter or the range, shows when the filtered query answers or not.
      }
    }
    const logs = await node.getLogs(this.watched(), wallet, from, to);
    node.filtered = true;
    return logs;
  }
}
