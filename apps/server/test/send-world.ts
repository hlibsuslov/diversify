import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { address, getBase58Decoder, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { findAssociatedTokenPda } from "@solana-program/token";
import { decodeFunctionData, keccak256, pad, parseTransaction, toHex } from "viem";
import type { Abi, Hex, TransactionSerialized } from "viem";
import { vi } from "vitest";
import { NATIVE, type SendGroup, type StepTiming, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { blockStateAbi, erc20Abi } from "../src/chains/evm/abis.ts";
import { EVM_CHAIN_CONFIG } from "../src/chains/evm/dexes.ts";
import { loadConfig } from "../src/config.ts";
import type { ChainDriver } from "../src/chains/types.ts";
import { BOOK_KEY } from "../src/engine/address-book.ts";
import { AssetHealth } from "../src/engine/asset-health.ts";
import { Executor } from "../src/engine/executor.ts";
import { sendGroupView } from "../src/engine/send-group.ts";
import { StepClock } from "../src/engine/step-timing.ts";
import { fakeChain, MULTICALL3 } from "./evm/fake-chain.ts";
import { BOUGHT, POOL, USDT, venueCall, venueContracts, WBNB, type VenueCall } from "./evm/fake-venue.ts";
import { RpcError, rpcFeeHistory, rpcReceipt } from "./evm/fake-rpc.ts";
import { addr, parsedMint, parsedTokenAccount, rpcContext, simulation, SYSTEM_PROGRAM, tokenEntry, TOKEN_PROGRAM } from "./solana/helpers.ts";

/**
 * Sends of several assets from one wallet to one recipient by the whole engine (the API, the executor, the real chain drivers) on a
 * simulated clock, against a fake chain that keeps balances: how long they take, how many transactions they are, and what a lost answer,
 * a dropped or a failed transaction leaves behind. Every request is answered after the same time; nothing here is a real network.
 */
export type SendChain = "solana" | "ethereum" | "bsc";
/**
 * What the chain does with a transaction. "lost": it takes it and the answer never arrives. "dropped": it says yes and forgets it.
 * "outrun" (EVM): another transaction of the same key, sent from elsewhere, lands on its nonce.
 */
type Fate = "ok" | "lost" | "dropped" | "reverted" | "outrun";

export interface SentTx {
  hash: string;
  /** What it moves, and to whom. */
  moves: { asset: string; amount: bigint; to: string }[];
  nonce: number | null;
  /** When the chain first took it. */
  at: number;
  /** When it landed; null: not yet. */
  landedAt: number | null;
  failed: boolean;
}

interface FakeNode {
  env: Record<string, string>;
  tokens: string[];
  recipient: string;
  wallet: string;
  held: Map<string, bigint>;
  received: Map<string, bigint>;
  sent: SentTx[];
  /** EVM: how many times the usual price gas costs now, and the transactions refused because the wallet can't pay for all that wait. */
  gasTimes: bigint;
  unpaid: number;
  /** Solana: tokens the recipient has an account of; a transfer of any other opens one and pays its rent. */
  opened: Set<string>;
  /** EVM: how long after a transaction landed the node that is asked for receipts still doesn't know it, ms; the one that counts nonces does. */
  receiptsLag: (tx: SentTx) => number;
  /** Once the wallet is known. */
  ready?(): Promise<void>;
  answer(method: string, params: unknown[]): unknown;
}

export interface WorldOptions {
  chain: SendChain;
  tokens: number;
  rpcMs?: number;
  /** What happens to the n-th transaction the chain takes (0 is the first), by what it moves. */
  fate?: (n: number, tx: SentTx) => Fate;
  /** Solana: how long the n-th transaction takes to be confirmed. */
  landsAfterMs?: (n: number) => number;
  /**
   * Solana: the nodes as they answered on 2026-12-29. "public": the two free ones the engine starts with; "own": a free plan's endpoint of
   * the owner's before them, 10 requests a second (helius.dev/docs/billing/rate-limits); "own_fine": the same without a limit; "own_spent":
   * its credits are used up, so it refuses everything; "none": every node refuses everything over its limit. Default: one node without limits.
   */
  nodes?: "public" | "own" | "own_fine" | "own_spent" | "none";
  /** How many of api.mainnet-beta's 10 token account lists per 10 s other work from this address takes: deposit scans, buys. */
  othersTake?: number;
  /** Solana: tokens (by index) whose account on the wallet is frozen, and what their mints carry of Token-2022. */
  frozen?: number[];
  extensions?: Record<number, { extension: string; state?: unknown }[]>;
  /** Solana: a transfer that the simulation of its transaction refuses. */
  refuses?: (move: SentTx["moves"][number]) => boolean;
  /** EVM: gas costs this many times as much from the moment the send is queued. */
  gasRises?: bigint;
  /** BNB Smart Chain: the wallet also holds USDT, and there is a venue to trade it on. */
  venue?: boolean;
}

const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
const RPC_URL = "http://node.example/";
export const GROUP = "g-12345678";
const PUBLIC_NODE = "https://solana.publicnode.com";
const MAINNET_BETA = "https://api.mainnet-beta.solana.com";
/** Requests per 10 s that api.mainnet-beta takes of one method (its x-ratelimit-method-limit, 2026-12-29); 100 of any other. */
const BETA_LIMITS: Record<string, number> = { getTokenAccountsByOwner: 10, getMultipleAccounts: 50, getBalance: 150 };

/** What publicnode refuses the owner's server with 403 (its provider status, 2026-12-29); a probe from elsewhere got the second. */
const DENIED = ["getTokenAccountsByOwner", "getMultipleAccounts"];

/** What a node answers instead of the request, when it refuses it. */
function limiter(nodes: WorldOptions["nodes"], othersTake: number): (url: string, method: string) => Response | null {
  const windows = new Map<string, { until: number; used: number }>();
  const over = (key: string, limit: number, ms: number) => {
    const now = Date.now();
    const last = windows.get(key);
    const w = last && last.until > now ? last : { until: now + ms, used: 0 };
    windows.set(key, w);
    return ++w.used > limit;
  };
  const refuse = (status: number, headers: Record<string, string> = {}) => new Response("{}", { status, headers });
  return (url, method) => {
    if (nodes === "none") return refuse(429, { "retry-after": "30" });
    if (url.startsWith(PUBLIC_NODE)) return DENIED.includes(method) ? refuse(403) : null;
    if (url.startsWith(MAINNET_BETA)) {
      const left = (BETA_LIMITS[method] ?? 100) - (method === "getTokenAccountsByOwner" ? othersTake : 0);
      if (!over(`beta:${method}`, left, 10_000)) return null;
      return refuse(429, { "retry-after": "10", "x-ratelimit-method-remaining": "-1" });
    }
    // What Helius answers past the plan's credits, with HTTP 200 (seen 2026-12-22, isEndpointRefusal in the driver).
    if (nodes === "own_spent") return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32429, message: "max usage reached" } }));
    return nodes === "own" && over("own", 10, 1_000) ? refuse(429) : null;
  };
}

const BLOCK_MS = { ethereum: 12_000, bsc: 450 } as const;
const GAS_PRICE = { ethereum: 1_000_000_000n, bsc: 50_000_000n } as const;
const E18 = 10n ** 18n;
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const WITHDRAWAL = "0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65";
/** Each token's balance: 10 of it, with 6 decimals. */
export const HELD = 10_000_000n;
const lower = (s: string) => s.toLowerCase();

const pay = (n: FakeNode, tx: SentTx, fee: bigint): void => {
  n.held.set(NATIVE, n.held.get(NATIVE)! - fee);
  if (tx.failed) return;
  for (const m of tx.moves) {
    n.held.set(m.asset, (n.held.get(m.asset) ?? 0n) - m.amount);
    n.received.set(m.asset, (n.received.get(m.asset) ?? 0n) + m.amount);
  }
};
const short = (n: FakeNode, moves: SentTx["moves"]): boolean => moves.some((m) => (n.held.get(m.asset) ?? 0n) < m.amount);

function evmNode(o: WorldOptions, chain: "ethereum" | "bsc"): FakeNode {
  const cfg = EVM_CHAIN_CONFIG[chain];
  const tokens = Array.from({ length: o.tokens }, (_, i) => `0x${(0xb000 + i).toString(16).padStart(40, "0")}`);
  const started = Math.floor(Date.now() / BLOCK_MS[chain]);
  const height = () => 1_000n + BigInt(Math.floor(Date.now() / BLOCK_MS[chain]) - started);
  const pool = new Map<number, SentTx & VenueCall & { gas: bigint; block: bigint; ceiling: bigint; cost: bigint; price: bigint; coinAfter: bigint }>();
  let mined = 0;
  /** What the venue may take of the wallet's USDT. */
  let allowance = 0n;
  const price = () => GAS_PRICE[chain] * node.gasTimes;
  /** Transactions land with the next block after they came, in the order of their nonces, never past a missing one. */
  const settle = () => {
    for (let tx = pool.get(mined); tx; tx = pool.get(mined)) {
      const before = pool.get(mined - 1)?.landedAt ?? 0;
      const block = Math.max(Math.floor(tx.at / BLOCK_MS[chain]) + 1, Math.floor(before / BLOCK_MS[chain]));
      if (block * BLOCK_MS[chain] > Date.now() || tx.ceiling < price()) return;
      tx.landedAt = block * BLOCK_MS[chain];
      tx.block = 1_000n + BigInt(block - started);
      tx.failed ||= cant(tx);
      tx.price = price();
      pay(node, tx, tx.gas * tx.price);
      if (!tx.failed) {
        if (tx.allows !== undefined) allowance = tx.allows;
        if (tx.gains) {
          allowance -= tx.moves[0]!.amount;
          node.held.set(tx.gains.asset, (node.held.get(tx.gains.asset) ?? 0n) + tx.gains.amount);
        }
      }
      tx.coinAfter = node.held.get(NATIVE)!;
      mined++;
    }
  };
  const { handlers: calls } = fakeChain({
    ...(o.venue
      ? venueContracts(
          (asset) => node.held.get(asset) ?? 0n,
          () => allowance,
        )
      : {}),
    [MULTICALL3]: { abi: blockStateAbi as Abi, fns: { getBlockNumber: () => height(), getEthBalance: () => node.held.get(NATIVE)! } },
    ...Object.fromEntries(
      tokens.map((t, i) => [
        t,
        {
          abi: erc20Abi as Abi,
          fns: { symbol: () => `T${i}`, name: () => `T${i}`, decimals: () => 6, balanceOf: () => node.held.get(t)!, transfer: () => true },
        },
      ]),
    ),
  });
  const doneBy = (to: string, data: Hex | undefined, value: bigint): VenueCall => {
    if (!data || data === "0x") return { moves: [{ asset: NATIVE, amount: value, to: lower(to) }] };
    const traded = o.venue ? venueCall(to, data) : null;
    if (traded) return traded;
    const { args } = decodeFunctionData({ abi: erc20Abi, data }) as { args: readonly [string, bigint] };
    return { moves: [{ asset: lower(to), amount: args[1], to: lower(args[0]) }] };
  };
  const cant = (does: VenueCall) => short(node, does.moves) || (does.gains !== undefined && allowance < does.moves[0]!.amount);
  let taken = 0;
  const outrun = new Set<string>();
  const send = (raw: TransactionSerialized): string => {
    const hash = keccak256(raw);
    const known = node.sent.find((t) => t.hash === hash);
    if (known && pool.get(known.nonce!) === known) throw new RpcError("already known");
    const p = parseTransaction(raw);
    if (p.nonce! < mined) throw new RpcError("nonce too low");
    if (pool.has(p.nonce!)) throw new RpcError("replacement transaction underpriced");
    // geth, core/txpool/validation.go (ValidateTransactionWithState, read 2026-12-29): the balance covers the value and the whole gas limit at
    // the most it may cost, of this one and of every other that waits.
    const ceiling = p.maxFeePerGas ?? p.gasPrice!;
    const cost = (p.value ?? 0n) + p.gas! * ceiling;
    const queued = [...pool].reduce((sum, [n, t]) => sum + (n >= mined ? t.cost : 0n), 0n);
    const balance = node.held.get(NATIVE)!;
    if (balance < queued + cost) {
      node.unpaid++;
      const why = `balance ${balance}, queued cost ${queued}, tx cost ${cost}, overshot ${queued + cost - balance}`;
      throw new RpcError(`insufficient funds for gas * price + value: ${why}`);
    }
    const tx = known ?? { hash, ...doneBy(p.to!, p.data, p.value ?? 0n), nonce: p.nonce!, at: Date.now(), landedAt: null, failed: false };
    const fate = known ? "ok" : (o.fate?.(taken++, tx) ?? "ok");
    if (!known) node.sent.push(tx);
    if (fate === "dropped") return hash;
    tx.failed = fate === "reverted" || fate === "outrun";
    if (fate === "outrun") outrun.add(hash);
    pool.set(p.nonce!, Object.assign(tx, { gas: p.data && p.data !== "0x" ? 46_000n : 21_000n, block: 0n, ceiling, cost, price: 0n, coinAfter: 0n }));
    if (fate === "lost") throw new RpcError("the answer was lost");
    return hash;
  };
  const answers: Record<string, (params: unknown[]) => unknown> = {
    ...calls,
    eth_chainId: () => toHex(cfg.evmChainId),
    eth_blockNumber: () => toHex(height()),
    eth_getBalance: ([, block]) => {
      const at = String(block).startsWith("0x") ? BigInt(String(block)) : height();
      return toHex([...pool.values()].findLast((t) => t.landedAt !== null && t.block <= at)?.coinAfter ?? E18);
    },
    eth_getTransactionCount: ([, block]) => {
      let next = mined;
      if (block === "pending") while (pool.has(next)) next++;
      else if (block !== "latest") next = [...pool.values()].filter((t) => t.landedAt !== null && t.block <= BigInt(String(block))).length;
      return toHex(next);
    },
    eth_feeHistory: () => rpcFeeHistory(price(), [0n, 1_000n, 2_000n]),
    eth_gasPrice: () => toHex(price()),
    eth_estimateGas: ([tx]) => {
      const t = tx as { to: string; data?: Hex; value?: Hex };
      if (cant(doneBy(t.to, t.data, BigInt(t.value ?? "0x0")))) throw new RpcError("execution reverted: transfer amount exceeds balance", 3);
      return toHex(t.data && t.data !== "0x" ? 46_000n : 21_000n);
    },
    eth_sendRawTransaction: ([raw]) => send(raw as TransactionSerialized),
    eth_getTransactionByHash: () => null,
    eth_getTransactionReceipt: ([hash]) => {
      const t = [...pool.values()].find((x) => x.hash === hash && x.landedAt !== null);
      if (!t || outrun.has(t.hash) || Date.now() < t.landedAt! + node.receiptsLag(t)) return null;
      const [m] = t.moves;
      const word = (value: string | bigint) => pad(typeof value === "bigint" ? toHex(value) : (value as Hex), { size: 32 });
      const log = (address: string, topics: string[], amount: bigint) => ({
        address,
        topics,
        data: word(amount),
        blockNumber: toHex(t.block),
        blockHash: `0x${"b".repeat(64)}`,
        transactionHash: t.hash,
        transactionIndex: "0x0",
        logIndex: "0x0",
        removed: false,
      });
      const { gains } = t;
      const logs = [
        ...(m && m.asset !== NATIVE ? [log(m.asset, [TRANSFER, word(node.wallet), word(m.to)], m.amount)] : []),
        ...(gains?.asset === NATIVE ? [log(WBNB, [WITHDRAWAL, word(POOL)], gains.amount)] : []),
        ...(gains && gains.asset !== NATIVE ? [log(gains.asset, [TRANSFER, word(POOL), word(node.wallet)], gains.amount)] : []),
      ];
      return rpcReceipt({
        transactionHash: t.hash,
        blockNumber: toHex(t.block),
        from: node.wallet,
        to: !m ? USDT : m.asset === NATIVE ? m.to : m.asset,
        gasUsed: toHex(t.gas),
        effectiveGasPrice: toHex(t.price),
        status: t.failed ? "0x0" : "0x1",
        logs: t.failed ? [] : logs,
      });
    },
  };
  const node: FakeNode = {
    env: { [chain === "ethereum" ? "DIVERSIFY_RPC_ETHEREUM" : "DIVERSIFY_RPC_BSC"]: RPC_URL },
    tokens,
    recipient: `0x${"c01d".repeat(10)}`,
    wallet: "",
    held: new Map([[NATIVE, E18], ...tokens.map((t): [string, bigint] => [t, HELD]), ...(o.venue ? [[USDT, 1_000n * E18] as const] : [])]),
    received: new Map(),
    sent: [],
    gasTimes: 1n,
    unpaid: 0,
    opened: new Set(),
    receiptsLag: () => 0,
    answer: (method, params) => {
      settle();
      const f = answers[method];
      if (!f) throw new RpcError(`not faked: ${method}`, -32601);
      return f(params);
    },
  };
  return node;
}

function solanaNode(o: WorldOptions): FakeNode {
  const SOL = 1_000_000_000n;
  const RENT = 2_039_280n;
  /** The medians of production (docs/design/buy-speed.md), as in solana/speed-world.ts. */
  const lands = o.landsAfterMs ?? ((n: number) => 2_600 + ((n * 370) % 1_600));
  const tokens = Array.from({ length: o.tokens }, (_, i) => addr(100 + i));
  const started = Date.now();
  const slot = () => 1_000 + Math.floor((Date.now() - started) / 400);
  const landing = new Map<
    string,
    { at: number; paid: { before: bigint; after: bigint } | null; tx: SentTx; fee: bigint; rent: bigint; slot: number; had: Map<string, bigint> }
  >();
  const opened = new Set<string>();
  const rentOf = (moves: SentTx["moves"]) => moves.reduce((n, m) => n + (m.asset !== NATIVE && !opened.has(m.asset) ? RENT : 0n), 0n);
  /** Whether the wallet would be left with less coin than an account must hold: the network refuses such a transaction. */
  const belowRent = (moves: SentTx["moves"], cost: bigint): boolean => {
    const left = node.held.get(NATIVE)! - cost - moves.reduce((n, m) => n + (m.asset === NATIVE ? m.amount : 0n), 0n);
    return left !== 0n && left < 890_880n;
  };
  const settle = () => {
    for (const l of [...landing.values()].filter((x) => x.paid === null && x.at <= Date.now()).sort((a, b) => a.at - b.at)) {
      l.tx.landedAt = l.at;
      l.tx.failed ||= short(node, l.tx.moves) || belowRent(l.tx.moves, l.fee + rentOf(l.tx.moves));
      if (!l.tx.failed) l.rent = rentOf(l.tx.moves);
      l.had = new Map(l.tx.moves.flatMap((m) => (opened.has(m.asset) ? [[m.asset, node.received.get(m.asset) ?? 0n]] : [])));
      const before = node.held.get(NATIVE)!;
      pay(node, l.tx, l.fee + l.rent);
      if (!l.tx.failed) for (const m of l.tx.moves) opened.add(m.asset);
      l.paid = { before, after: node.held.get(NATIVE)! };
      l.slot = slot();
    }
  };
  const read = (raw: string, message = false) => {
    const bytes = getBase64Encoder().encode(raw);
    const tx = message ? null : getTransactionDecoder().decode(bytes);
    const msg = getCompiledTransactionMessageDecoder().decode(tx?.messageBytes ?? bytes);
    if (!("instructions" in msg)) throw new Error("unknown message version");
    const key = (i: number) => String(msg.staticAccounts[i]);
    const moves = msg.instructions.flatMap((i, at): (SentTx["moves"][number] & { at: number })[] => {
      const program = key(i.programAddressIndex);
      if (program === TOKEN_PROGRAM && i.data?.[0] === 12) {
        const [mint, into] = [key(i.accountIndices![1]!), key(i.accountIndices![2]!)];
        const theirs = atas.get(into)?.mint === mint && atas.get(into)!.theirs;
        return [{ at, asset: mint, amount: Buffer.from(i.data).readBigUInt64LE(1), to: theirs ? node.recipient : into }];
      }
      if (program === SYSTEM_PROGRAM && i.data?.[0] === 2)
        return [{ at, asset: NATIVE, amount: Buffer.from(i.data).readBigUInt64LE(4), to: key(i.accountIndices![1]!) }];
      return [];
    });
    const budget = (tag: number) => {
      const i = msg.instructions.find((x) => key(x.programAddressIndex) === COMPUTE_BUDGET && x.data?.[0] === tag);
      return i?.data ? Buffer.from(i.data) : null;
    };
    const [limit, price] = [BigInt(budget(2)?.readUInt32LE(1) ?? 0), budget(3)?.readBigUInt64LE(1) ?? 0n];
    return {
      moves,
      fee: 5_000n + (limit * price + 999_999n) / 1_000_000n,
      hash: getBase58Decoder().decode(Object.values(tx?.signatures ?? {})[0] ?? new Uint8Array(64)),
    };
  };
  let taken = 0;
  const send = (raw: string): string => {
    const { moves, hash, fee } = read(raw);
    if (landing.has(hash)) return hash;
    const known = node.sent.find((t) => t.hash === hash);
    const tx = known ?? { hash, moves, nonce: null, at: Date.now(), landedAt: null, failed: false };
    const n = taken;
    const fate = known ? "ok" : (o.fate?.(taken++, tx) ?? "ok");
    if (!known) node.sent.push(tx);
    if (fate === "dropped") return hash;
    tx.failed = fate === "reverted";
    landing.set(hash, { at: Date.now() + lands(n), paid: null, tx, fee, rent: 0n, slot: 0, had: new Map() });
    if (fate === "lost") throw new RpcError("the answer was lost");
    return hash;
  };
  const account = (mint: string) =>
    parsedTokenAccount({
      mint,
      owner: node.wallet,
      amount: node.held.get(mint) ?? 0n,
      ...(o.frozen?.includes(tokens.indexOf(mint)) ? { state: "frozen" } : {}),
    });
  /** Associated token accounts, of the wallet and of the recipient. */
  const atas = new Map<string, { mint: string; theirs: boolean }>();
  const accountAt = (key: string) => {
    if (tokens.includes(key)) return parsedMint({ extensions: o.extensions?.[tokens.indexOf(key)] ?? [] });
    if (key === node.wallet)
      return { data: ["", "base64"], executable: false, lamports: Number(node.held.get(NATIVE)!), owner: SYSTEM_PROGRAM, rentEpoch: 0, space: 0 };
    const ata = atas.get(key);
    if (!ata) return null;
    if (!ata.theirs) return account(ata.mint);
    return opened.has(ata.mint) ? parsedTokenAccount({ mint: ata.mint, owner: node.recipient, amount: node.received.get(ata.mint) ?? 0n }) : null;
  };
  const answers: Record<string, (params: unknown[]) => unknown> = {
    getBalance: ([owner]) => rpcContext(Number(owner === node.wallet ? node.held.get(NATIVE)! : SOL)),
    getTokenAccountsByOwner: ([owner, by]) => {
      const filter = by as { mint?: string; programId?: string };
      const mints = filter.mint ? [filter.mint] : filter.programId === TOKEN_PROGRAM ? tokens : [];
      return rpcContext(owner === node.wallet ? mints.map((m, i) => ({ pubkey: addr(30 + i), account: account(m) })) : []);
    },
    getAccountInfo: ([key]) => rpcContext(accountAt(String(key))),
    getMultipleAccounts: ([list]) => rpcContext((list as string[]).map(accountAt)),
    getMinimumBalanceForRentExemption: () => Number(RENT),
    getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: slot() + 150 }),
    getBlockHeight: () => slot(),
    getSlot: () => slot(),
    isBlockhashValid: () => rpcContext(false),
    getFeeForMessage: ([message]) => rpcContext(Number(read(String(message), true).fee)),
    getSignaturesForAddress: () => [],
    simulateTransaction: ([raw]) => {
      const { moves, fee } = read(String(raw));
      const bad = moves.find((m) => o.refuses?.(m) || short(node, [m]));
      if (bad) return simulation({ err: { InstructionError: [bad.at, { Custom: 1 }] } });
      return belowRent(moves, fee + rentOf(moves)) ? simulation({ err: { InsufficientFundsForRent: { account_index: 0 } } }) : simulation();
    },
    sendTransaction: ([raw]) => send(String(raw)),
    getSignatureStatuses: ([list]) =>
      rpcContext(
        (list as string[]).map((s) => {
          const l = landing.get(s);
          if (!l?.paid) return null;
          return { slot: l.slot, confirmations: 1, err: l.tx.failed ? { InstructionError: [2, { Custom: 1 }] } : null, confirmationStatus: "confirmed" };
        }),
      ),
    getTransaction: ([s]) => {
      const l = landing.get(String(s));
      if (!l?.paid) return null;
      const tokensMoved = l.tx.failed ? [] : l.tx.moves.filter((m) => m.asset !== NATIVE);
      const keys = [node.wallet, node.recipient, ...tokensMoved.map((_, i) => addr(41 + i))];
      const got = l.tx.moves.reduce((n, m) => n + (m.asset === NATIVE && !l.tx.failed ? Number(m.amount) : 0), 0);
      return {
        slot: l.slot,
        blockTime: Math.floor(l.at / 1000),
        version: 0,
        meta: {
          err: l.tx.failed ? { InstructionError: [2, { Custom: 1 }] } : null,
          fee: Number(l.fee),
          preBalances: [Number(l.paid.before), 0, ...tokensMoved.map((m) => (l.had.has(m.asset) ? Number(RENT) : 0))],
          postBalances: [Number(l.paid.after), got, ...tokensMoved.map(() => Number(RENT))],
          preTokenBalances: tokensMoved.flatMap((m, i) => (l.had.has(m.asset) ? [tokenEntry(2 + i, m.asset, node.recipient, l.had.get(m.asset)!)] : [])),
          postTokenBalances: tokensMoved.map((m, i) => tokenEntry(2 + i, m.asset, node.recipient, (l.had.get(m.asset) ?? 0n) + m.amount)),
          innerInstructions: [],
          logMessages: [],
        },
        transaction: {
          signatures: [s],
          message: {
            recentBlockhash: addr(77),
            instructions: [],
            accountKeys: keys.map((pubkey, i) => ({ pubkey, signer: i === 0, writable: true, source: "transaction" })),
          },
        },
      };
    },
  };
  const node: FakeNode = {
    env: { DIVERSIFY_RPC_SOLANA: RPC_URL },
    ready: async () => {
      for (const mint of tokens)
        for (const theirs of [false, true]) {
          const owner = address(theirs ? node.recipient : node.wallet);
          const [ata] = await findAssociatedTokenPda({ owner, mint: address(mint), tokenProgram: address(TOKEN_PROGRAM) });
          atas.set(ata, { mint, theirs });
        }
    },
    tokens,
    recipient: addr(8),
    wallet: "",
    held: new Map([[NATIVE, SOL], ...tokens.map((t): [string, bigint] => [t, HELD])]),
    received: new Map(),
    sent: [],
    gasTimes: 1n,
    unpaid: 0,
    opened,
    receiptsLag: () => 0,
    answer: (method, params) => {
      settle();
      const f = answers[method];
      if (!f) throw new RpcError(`not faked: ${method}`, -32601);
      return f(params);
    },
  };
  return node;
}

export interface SendWorld {
  app: App;
  node: FakeNode;
  wallet: Wallet;
  /** Requests the engine made: when, and what for. */
  requests: { at: number; method: string; host: string; refused: boolean }[];
  inject: <T>(method: "GET" | "POST", url: string, payload?: object) => Promise<{ status: number; body: T }>;
  /** Runs the engine on the simulated clock until `done`, at most `maxMs`; how long it took, ms. */
  runUntil: (done: () => boolean, maxMs?: number) => Promise<number>;
  timings: () => StepTiming[];
  /**
   * The engine's process dies at its n-th write from now, before it or right after it, and starts again on what is stored. How many lives it
   * had so far: 1 when it had fewer writes to make.
   */
  killAt: (n: number) => () => number;
  /** The server on a real port, for the live stream; the test's own way to it, past the fake network. */
  listen: () => Promise<number>;
  realFetch: typeof fetch;
  /** The nodes refuse nothing from now on. */
  recover: () => void;
  /** Asks for the whole send as the panel does, and waits for the answer. */
  send: (body?: object) => Promise<{ status: number; body: SendGroup }>;
  /** Until every asset of the send is over. */
  finish: (maxMs?: number) => Promise<SendGroup>;
  close: () => Promise<void>;
}

export async function sendWorld(o: WorldOptions): Promise<SendWorld> {
  // WebCrypto (addresses, keys, signatures) and the vault's password answer outside the simulated clock: time stands still while a call is out.
  let outside = 0;
  const standStill = (target: object, names: string[]) => {
    const calls = target as Record<string, (...args: unknown[]) => Promise<unknown>>;
    for (const name of names) {
      const real = calls[name]!.bind(target); // every name passed is a method of the target
      vi.spyOn(calls, name).mockImplementation(async (...args) => {
        outside++;
        try {
          return await real(...args);
        } finally {
          outside--;
        }
      });
    }
  };
  standStill(crypto.subtle, ["digest", "sign", "verify", "importKey", "exportKey", "generateKey"]);
  const dir = mkdtempSync(join(tmpdir(), "diversify-send-"));
  const turn = setImmediate;
  const node = o.chain === "solana" ? solanaNode(o) : evmNode(o, o.chain);
  const requests: SendWorld["requests"] = [];
  let slow = 0;
  let refused = o.nodes ? limiter(o.nodes, o.othersTake ?? 0) : () => null;
  const hosts = [...(o.nodes === "public" ? [] : [RPC_URL.slice(0, -1)]), ...(o.nodes ? [PUBLIC_NODE, MAINNET_BETA] : [])];
  if (o.nodes) node.env.DIVERSIFY_RPC_SOLANA = hosts.join(",");
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!hosts.some((h) => url.startsWith(h))) return new Response("{}", { status: 503 });
    const body = JSON.parse(String(init.body)) as { id: number; method: string; params?: unknown[] };
    const asked = { at: Date.now(), method: body.method, host: new URL(url).host, refused: false };
    requests.push(asked);
    if (slow > 0) await new Promise<void>((r) => setTimeout(r, slow));
    const no = slow > 0 ? refused(url, body.method) : null; // the setup has no limits
    if (no) {
      asked.refused = true;
      return no;
    }
    const answer = (() => {
      try {
        return { result: node.answer(body.method, body.params ?? []) };
      } catch (err) {
        if (err instanceof RpcError) return { error: { code: err.code, message: err.message } };
        throw err;
      }
    })();
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...answer }), { headers: { "content-type": "application/json" } });
  });

  const app = await createApp(
    loadConfig({
      DIVERSIFY_DATA_DIR: dir,
      DIVERSIFY_CHAINS: o.chain,
      DIVERSIFY_AUTH: "none",
      DIVERSIFY_ALLOW_LIVE: "true",
      DIVERSIFY_LOG_LEVEL: "error",
      ...node.env,
    }),
  );
  standStill(app.vault, ["unlock", "verifyPassword"]);
  const server = await buildServer(app);
  const inject: SendWorld["inject"] = async <T>(method: "GET" | "POST", url: string, payload?: object) => {
    const res = await server.inject({ method, url, ...(payload ? { payload } : {}) });
    return { status: res.statusCode, body: res.json() as T };
  };
  const traded = [USDT, BOUGHT];
  const perUnit = (asset: string) =>
    asset === NATIVE || lower(asset) === WBNB ? (o.chain === "solana" ? 150 / 1e9 : 600 / 1e18) : traded.includes(lower(asset)) ? 1 / 1e18 : 1 / 1e6;
  vi.spyOn(app.prices, "valueUsd").mockImplementation(async (_c, asset, amount) => Number(amount) * perUnit(asset));
  if (o.venue) {
    vi.spyOn(app.prices, "limitValueUsd").mockImplementation(async (_c, asset, amount) => Number(amount) * perUnit(asset));
    vi.spyOn(app.prices, "amountForUsd").mockImplementation(async (_c, asset, value) => BigInt(Math.floor(value / perUnit(asset))));
    for (const [address, symbol] of [
      [USDT, "USDT"],
      [BOUGHT, "BOUGHT"],
    ] as const) {
      app.store.upsertTokenSeed({ chain: o.chain, address, symbol, name: symbol, decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] });
      app.store.setTokenRisk(o.chain, address, { level: "low", flags: [], checkedAt: new Date().toISOString() });
    }
  }
  vi.spyOn(app.catalog, "refreshMarket").mockResolvedValue(new Map());
  await inject("POST", "/api/vault/init", { password: "correct horse battery staple" });
  app.store.updateSettings({ tradingMode: "live" });
  const { body: wallet } = await inject<Wallet>("POST", "/api/wallets", { mode: "generate", chain: o.chain, label: "W" });
  node.wallet = o.chain === "solana" ? wallet.address : lower(wallet.address);
  await node.ready?.();
  app.store.setKv(BOOK_KEY, [
    { id: "00000000-0000-4000-8000-000000000001", chain: o.chain, address: node.recipient, label: "Cold", createdAt: new Date().toISOString() },
  ]);
  node.tokens.forEach((address, i) => {
    app.store.upsertTokenSeed({
      chain: o.chain,
      address,
      symbol: `T${i}`,
      name: `T${i}`,
      decimals: 6,
      logoUrl: null,
      source: "test",
      verified: true,
      tags: [],
    });
    // EVM wallets are read asset by asset: the ones the wallet ever received.
    app.store.insertDeposit({
      chain: o.chain,
      walletId: wallet.id,
      txHash: `seed-${i}`,
      logIndex: 0,
      asset: address,
      amount: HELD.toString(),
      fromAddress: null,
      blockNumber: "1",
      blockTime: null,
      status: "ignored",
      note: null,
      usdValue: null,
      simulated: false,
    });
  });
  slow = o.rpcMs ?? 60;

  vi.useFakeTimers({
    // Just after a block of every chain here: the longest wait for the next one.
    now: Math.ceil(Date.now() / 36_000) * 36_000 + 30,
    toFake: ["Date", "performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  Object.assign(app.executor, { clock: new StepClock(() => Date.now()) });
  app.executor.start();
  let lives = 1;
  /** Each process has a death of its own: what a dead one still waits for must not come back in the next life. */
  let proc: Mortal = { left: Infinity, dead: false };
  const revive = () => {
    lives++;
    app.executor.stop();
    proc = { left: Infinity, dead: false };
    Object.assign(app, { executor: engine(app, proc) });
  };
  const killAt: SendWorld["killAt"] = (n) => {
    app.executor.stop();
    proc = { left: n, dead: false };
    Object.assign(app, { executor: engine(app, proc) });
    return () => lives;
  };
  const runUntil: SendWorld["runUntil"] = async (done, maxMs = 1_800_000) => {
    const from = Date.now();
    for (let i = 0; i < 200_000 && !done() && Date.now() - from < maxMs; i++) {
      if (proc.dead) revive();
      for (let quiet = 0; quiet < 6; quiet = outside > 0 ? 0 : quiet + 1) await new Promise<void>((r) => turn(r));
      if (!done()) await vi.advanceTimersToNextTimerAsync();
    }
    return Date.now() - from;
  };
  const answered = async <T>(asked: Promise<T>): Promise<T> => {
    let over = false;
    const done = asked.finally(() => (over = true));
    await runUntil(() => over);
    return done;
  };
  const send: SendWorld["send"] = (body = {}) =>
    answered(
      inject<SendGroup>("POST", "/api/withdraw/group", {
        walletId: wallet.id,
        to: node.recipient,
        items: [...node.tokens, NATIVE].map((asset) => ({ asset, amount: "max" })),
        confirm: true,
        groupId: GROUP,
        ...body,
      }).finally(() => (node.gasTimes = o.gasRises ?? node.gasTimes)),
    );
  const finish: SendWorld["finish"] = async (maxMs = 600_000) => {
    await runUntil(() => sendGroupView(app.store, GROUP)?.state !== "sending", maxMs);
    return sendGroupView(app.store, GROUP)!; // asked for after it was accepted
  };
  return {
    app,
    node,
    wallet,
    requests,
    inject,
    runUntil,
    killAt,
    listen: async () => {
      await server.listen({ port: 0, host: "127.0.0.1" });
      return (server.server.address() as { port: number }).port;
    },
    realFetch,
    recover: () => {
      refused = () => null;
    },
    send,
    finish,
    timings: () =>
      (app.store.db.prepare("SELECT data FROM events WHERE type = 'executor.timing'").all() as { data: string }[]).map(
        (r) => (JSON.parse(r.data) as { timing: StepTiming }).timing,
      ),
    close: async () => {
      app.executor.stop();
      vi.useRealTimers();
      await server.close();
      app.stop();
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Windows may still hold the file for a moment.
      }
    },
  };
}

class Killed extends Error {}

interface Mortal {
  /** Writes it still makes; each counts twice, before and after it. */
  left: number;
  dead: boolean;
}

/** An executor over the app's own store and drivers that can write and ask nothing more once its process is dead. */
function engine(app: App, proc: Mortal): Executor {
  const alive = () => {
    if (proc.dead) throw new Killed();
  };
  const dying = () => {
    alive();
    if (--proc.left > 0) return;
    proc.dead = true;
    throw new Killed();
  };
  const guard = <T extends object>(target: T, around: (name: string, call: () => unknown) => unknown): T =>
    new Proxy(target, {
      get: (t, name) => {
        const v = Reflect.get(t, name, t) as unknown;
        return typeof v === "function" && typeof name === "string" ? (...args: unknown[]) => around(name, () => v.apply(t, args)) : v;
      },
    });
  const { vault, bus, prices, catalog, config } = app;
  const health = new AssetHealth(app.store);
  const store = guard(app.store, (name, call) => {
    alive();
    const writes = /^(update|transition|insert)Execution$|^transaction$/.test(name) && !app.store.db.isTransaction;
    if (writes) dying();
    const out = call();
    if (writes) dying();
    return out;
  });
  const chains = guard(app.chains, (name, call) => {
    if (name !== "get") return call();
    return guard(call() as ChainDriver, (_name, ask) => {
      alive();
      const out = ask();
      if (!(out instanceof Promise)) return out;
      return out.finally(alive);
    });
  });
  const executor = new Executor({ store, chains, vault, bus, prices, catalog, config, health });
  Object.assign(executor, { clock: new StepClock(() => Date.now()) });
  executor.start();
  return executor;
}

/** The assets of a send as the owner picks them: every token in full, and the coin's `coin` last. */
export const itemsOf = (w: SendWorld, coin: bigint | null): { asset: string; amount: string }[] => [
  ...w.node.tokens.map((asset) => ({ asset, amount: HELD.toString() })),
  ...(coin === null ? [] : [{ asset: NATIVE, amount: coin.toString() }]),
];
