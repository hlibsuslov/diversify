import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { pad, toHex } from "viem";
import type { Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StrategyFundResult } from "@diversify/shared";
import { buildServer } from "../../src/api/http.ts";
import { createApp, type App } from "../../src/app.ts";
import { erc20Abi } from "../../src/chains/evm/abis.ts";
import { loadConfig } from "../../src/config.ts";
import { insertBridgeOp } from "../../src/db/bridge-store.ts";
import { scanGaps } from "../../src/engine/scan-gaps.ts";
import { fakeChain } from "./fake-chain.ts";
import { HttpFailure, RpcError, startFakeRpc } from "./fake-rpc.ts";
import type { FakeRpc, RpcHandler } from "./fake-rpc.ts";

/**
 * A wallet whose scan fell further behind than the nodes keep logs (measured on BNB Chain, 2026-12-22: publicnode about 10,000 blocks,
 * bsc-dataseed none at all). The engine, its database and the real driver run against small fake nodes with the refusals measured there.
 */

const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const USDT = "0x55d398326f99059ff775485246999027b3197955";
const USDC = "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d";
const WBNB = "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c";
const CAKE = "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82";
const WALLET = "0x1111111111111111111111111111111111111111";
const SECOND = "0x3333333333333333333333333333333333333333";
const SENDER = "0x2222222222222222222222222222222222222222";
const E18 = 10n ** 18n;
const KEPT = 10_000n;

interface Transfer {
  block: bigint;
  to: string;
  amount: bigint;
  token?: string;
}
interface World {
  head: bigint;
  /** Tokens whose balance can't be read. */
  mute: Set<string>;
  /** What the wallets sent out by themselves: each is one transaction, so it moves the nonce. */
  spent: { block: bigint; from: string; amount: bigint }[];
  transfers: Transfer[];
  coin: Map<bigint, bigint>;
}

const archive = () =>
  new HttpFailure({ status: 403, body: { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Archive requests require a personal token." } } });
const refusesLogs: RpcHandler = () => {
  throw new RpcError("limit exceeded", -32005);
};

let world: World;
let nodes: FakeRpc[] = [];
let dir: string;
let app: App;
let server: FastifyInstance;

const hash = (t: Transfer) => pad(toHex(t.block * 1000n + BigInt(world.transfers.indexOf(t))), { size: 32 });
const sentBy = (address: string, at: bigint) => world.spent.filter((t) => t.from === address && t.block <= at);
const held = (address: string, at: bigint) =>
  world.transfers.filter((t) => !t.token && t.to === address && t.block <= at).reduce((a, t) => a + t.amount, 0n) -
  sentBy(address, at).reduce((a, t) => a + t.amount, 0n);
const asked = (rpc: FakeRpc) => rpc.calls.filter((c) => c.method === "eth_getLogs").length;

/** The logs a node has (one that needs named tokens still answers for a single block without them, as publicnode does); `keeps` is how many blocks back, `widest` the longest range it answers. */
function logsOf(keeps: bigint, widest = 5_000n, full = false): RpcHandler {
  return ([filter]) => {
    const f = filter as { fromBlock: Hex; toBlock: Hex; address?: string[]; topics: (Hex | null)[] };
    const [from, to] = [BigInt(f.fromBlock), BigInt(f.toBlock)];
    if (from < world.head - keeps) throw archive();
    if (to - from + 1n > widest) throw new RpcError(`ranges over ${widest} blocks are not supported`, -32602);
    if (!f.address && !full && to > from) throw new RpcError("Please specify an address in your request", -32701);
    const wallet = `0x${f.topics[2]!.slice(-40)}`;
    return world.transfers
      .filter((t) => t.to === wallet && t.block >= from && t.block <= to && (!f.address || f.address.includes(t.token ?? USDT)))
      .map((t) => ({
        address: t.token ?? USDT,
        topics: [TRANSFER, pad(SENDER), pad(wallet as Hex)],
        data: pad(toHex(t.amount)),
        blockNumber: toHex(t.block),
        transactionHash: hash(t),
        transactionIndex: "0x0",
        blockHash: pad("0xcc"),
        logIndex: "0x0",
        removed: false,
      }));
  };
}

async function node(getLogs: RpcHandler): Promise<FakeRpc> {
  const heightOf = (tag: unknown) => (typeof tag === "string" && tag.startsWith("0x") ? BigInt(tag) : world.head);
  const recent = (tag: unknown) => {
    if (heightOf(tag) < world.head - 128n) throw archive();
    return heightOf(tag);
  };
  let at = 0n;
  const token = (symbol: string) => ({
    abi: erc20Abi,
    fns: {
      balanceOf: ([a]: readonly unknown[]) => {
        if (world.mute.has(symbol)) throw new RpcError("execution reverted", 3);
        return symbol === "USDT" ? held(String(a).toLowerCase(), at) : 0n;
      },
      decimals: () => 18,
      symbol: () => symbol,
      name: () => symbol,
    },
  });
  const { handlers } = fakeChain({ [USDT]: token("USDT"), [USDC]: token("USDC"), [WBNB]: token("WBNB"), [CAKE]: token("CAKE") });
  const rpc = await startFakeRpc({
    ...handlers,
    eth_call: (params) => {
      at = recent(params[1]);
      return handlers.eth_call!(params);
    },
    eth_blockNumber: () => toHex(world.head),
    eth_getBalance: ([, tag]) => toHex([...world.coin].filter(([b]) => b <= recent(tag)).reduce((a, [, v]) => a + v, 0n)),
    eth_getTransactionCount: ([address, tag]) => toHex(sentBy(String(address).toLowerCase(), recent(tag)).length),
    eth_getTransactionByHash: ([h]) => ({ hash: h, from: SENDER, to: USDT, value: "0x0", input: "0x", nonce: "0x0", gas: "0x1", type: "0x0", gasPrice: "0x1" }),
    eth_getBlockByNumber: ([n]) => ({ number: n, hash: pad("0xcc"), timestamp: toHex(Math.floor(Date.now() / 1000)), transactions: [] }),
    eth_getLogs: getLogs,
  });
  nodes.push(rpc);
  return rpc;
}

async function start(...logs: RpcHandler[]): Promise<FakeRpc[]> {
  const rpcs: FakeRpc[] = [];
  for (const l of logs) rpcs.push(await node(l));
  dir = mkdtempSync(join(tmpdir(), "diversify-scan-"));
  app = await createApp(
    loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "bsc", DIVERSIFY_AUTH: "none", DIVERSIFY_RPC_BSC: rpcs.map((r) => r.url).join(",") }),
  );
  server = await buildServer(app);
  return rpcs;
}

const wallet = (id = "w1", address = WALLET) =>
  app.store.insertWallet({ id, chain: "bsc", address, label: `BNB ${id}`, role: "deposit", secret: new Uint8Array(1) });
/** A strategy that takes USDT and never buys by itself in these tests. */
function strategy(walletId = "w1", triggerAssets = [USDT]) {
  const basket = app.store.saveBasket(null, { name: "B", chain: "bsc", description: "", sector: "", items: [{ token: CAKE, weightBps: 10_000 }] });
  return app.store.saveStrategy(null, "bsc", {
    name: "S",
    enabled: true,
    walletId,
    percentBps: 10_000,
    minDepositUsd: 0,
    triggerAssets,
    allocation: { mode: "basket", basketId: basket.id },
    rebalance: "weights",
    maxAssetsPerBuy: 5,
    schedule: { mode: "threshold", minBatchUsd: 1_000_000 },
    stockRules: { tradingHours: "market_hours", maxPremiumPct: 2, closedMarket: "wait", maxLastClosePremiumPct: null },
    destination: { mode: "hold" },
  } as never);
}
const arrive = (block: bigint, amount: bigint, to = WALLET) => world.transfers.push({ block, to, amount: amount * E18 });
const events = (type: string) => app.store.listEvents({ type, limit: 50 });
const credited = () =>
  app.store.db
    .prepare("SELECT amount FROM credits WHERE simulated = 0")
    .all()
    .reduce((a, c) => a + BigInt((c as { amount: string }).amount), 0n);
const tick = () => app.monitor.tick("bsc");
const position = (id = "w1") => {
  app.monitor.flushCursors();
  return BigInt(app.store.getCursor(id) ?? 0);
};
const fund = async (id: string, amount: string) => {
  const res = await server.inject({ method: "POST", url: `/api/strategies/${id}/fund`, payload: { asset: USDT, amount, runNow: false } });
  return { status: res.statusCode, body: res.json() as StrategyFundResult & { error?: string } };
};
/** Fixes the position of the wallets, then stops the engine for `blocks`. */
async function outage(blocks: bigint, meanwhile: () => void = () => undefined) {
  await tick();
  position();
  meanwhile();
  world.head += blocks;
}

beforeEach(() => {
  world = { head: 101_000_000n, mute: new Set(), transfers: [], spent: [], coin: new Map([[1n, E18]]) };
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server?.close();
  app?.stop();
  rmSync(dir, { recursive: true, force: true });
  for (const n of nodes) await n.close();
  nodes = [];
});

describe("nodes that serve no logs", () => {
  it("are left out after one refusal, and the error told is of the node that serves them", async () => {
    let down = false;
    const [, refusing] = await start((p) => {
      if (down) throw new RpcError("upstream is overloaded", -32000);
      return logsOf(KEPT)(p);
    }, refusesLogs);
    wallet();
    await outage(100n);
    down = true;
    for (let i = 0; i < 3; i++) await tick();
    const [warning, ...more] = events("monitor.scan");
    expect(more).toEqual([]);
    expect(warning?.message).toMatch(/upstream is overloaded/);
    expect(warning?.message).not.toMatch(/limit/i);
    expect(asked(refusing!)).toBe(8); // the range, then one block of it, without and with a filter, each once more by the client
    down = false;
    await tick();
    expect(app.monitor.syncStatus().find((c) => c.chain === "bsc")).toMatchObject({ state: "caught_up", error: null });
  });

  it("alone: it says that a node with logs is needed", async () => {
    await start(refusesLogs);
    wallet();
    await outage(100n);
    await tick();
    expect(events("monitor.scan")[0]?.message).toMatch(/No configured node serves token transfer logs/);
  });

  it("a node with a short range limit is asked in smaller pieces, and nothing is missed", async () => {
    await start(logsOf(KEPT, 50n));
    wallet();
    strategy();
    await outage(1_000n, () => {
      arrive(101_000_010n, 3n);
      arrive(101_000_900n, 4n);
    });
    for (let i = 0; i < 3; i++) await tick();
    expect(credited()).toBe(7n * E18);
    expect(position()).toBe(world.head - 15n);
  });
});

describe("nodes that serve logs in different ways", () => {
  const OTHER = "0x4444444444444444444444444444444444444444";

  it("a node that answers only for named tokens doesn't hide what another one can answer in full", async () => {
    const [named, full] = await start(logsOf(KEPT), logsOf(KEPT, 5_000n, true));
    wallet();
    const seen = () => app.store.listDeposits({ walletId: "w1", limit: 10, offset: 0 }).items.map((d) => d.asset);
    await outage(100n, () => world.transfers.push({ block: 101_000_010n, to: WALLET, amount: 5n, token: OTHER }));
    await tick();
    expect(seen()).toEqual([OTHER]);
    // Known now: the one that answers in full is asked alone.
    const before = asked(named!);
    world.head += 100n;
    await tick();
    expect(asked(named!)).toBe(before);
    expect(asked(full!)).toBeGreaterThan(1);
  });

  it("a node that answered for every token in one block is still asked for named tokens in a range", async () => {
    await start(logsOf(KEPT));
    wallet();
    strategy();
    await outage(1n);
    await tick();
    arrive(world.head + 5n, 3n);
    world.head += 100n;
    await tick();
    expect(credited()).toBe(3n * E18);
    expect(events("monitor.scan")).toEqual([]);
  });

  it("while the node that answers in full is down, the tokens the other leaves out are not taken for read", async () => {
    let down = false;
    await start(logsOf(KEPT), (p) => {
      if (down) throw new HttpFailure({ status: 503, body: "down" });
      return logsOf(KEPT, 5_000n, true)(p);
    });
    wallet();
    await outage(100n);
    await tick();
    const before = position();
    down = true;
    world.transfers.push({ block: world.head + 10n, to: WALLET, amount: 5n, token: OTHER });
    world.head += 100n;
    await tick();
    expect(position()).toBe(before);
    down = false;
    await tick();
    expect(app.store.listDeposits({ walletId: "w1", limit: 10, offset: 0 }).items.map((d) => d.asset)).toEqual([OTHER]);
  });

  it.each([
    ["HTTP 503", () => new HttpFailure({ status: 503, body: "Archive backend unavailable, blocks were pruned" })],
    ["a JSON-RPC error", () => new RpcError("Archive backend unavailable", -32000)],
  ])("an archive node in trouble (%s) is asked again, its blocks are not called gone", async (_, trouble) => {
    let down = true;
    await start(logsOf(KEPT), (p) => {
      if (down) throw trouble();
      return logsOf(10_000_000n)(p);
    });
    wallet();
    strategy();
    await outage(397_000n, () => arrive(101_100_000n, 6n));
    const before = position();
    await tick();
    expect(position()).toBe(before);
    expect(scanGaps(app.store)).toEqual([]);
    down = false;
    for (let i = 0; i < 6; i++) await tick();
    expect(credited()).toBe(6n * E18);
  });

  it("a narrow node past its history is read in bounded steps, and every block it has is read", async () => {
    const [rpc] = await start(logsOf(20_000n, 50n));
    wallet();
    strategy();
    await outage(397_000n, () => {
      arrive(101_378_000n, 3n);
      arrive(101_396_000n, 4n);
    });
    let most = 0;
    for (let i = 0; i < 20 && position() < world.head - 15n; i++) {
      const before = asked(rpc!);
      await tick();
      most = Math.max(most, asked(rpc!) - before);
    }
    expect(position()).toBe(world.head - 15n);
    expect(credited()).toBe(7n * E18);
    expect(scanGaps(app.store)).toMatchObject([{ from: "100999986", to: "101376999" }]);
    expect(most).toBeLessThanOrEqual(120); // 50 pages, plus finding the node's range limit and its oldest block once
  });
});

describe("the wallet's balance, while deposits are unread", () => {
  it("is refused when money also left since the scan: equal amounts out and in look like nothing happened", async () => {
    await start(logsOf(KEPT));
    wallet();
    const s = strategy();
    await tick();
    arrive(world.head + 1n, 25n);
    world.head += 40n;
    await tick();
    expect(credited()).toBe(25n * E18);
    app.store.db.prepare("DELETE FROM credits").run(); // its buy is done: the pot claims nothing any more
    world.spent.push({ block: world.head + 5n, from: WALLET, amount: 25n * E18 });
    arrive(world.head + 6n, 25n);
    world.head += 10n;
    expect(await fund(s.id, "max")).toMatchObject({ status: 409, body: { error: "deposits_unread" } });
    const preflight = await server.inject({ method: "GET", url: `/api/strategies/${s.id}/preflight` });
    expect(preflight.json<{ blockers: { code: string }[] }>().blockers.map((b) => b.code)).toContain("deposits_unread");
    world.head += 20n;
    await tick();
    expect(credited()).toBe(25n * E18);
    expect(await fund(s.id, "max")).toMatchObject({ status: 400 }); // all of it is in the pot
    expect(credited()).toBe(held(WALLET, world.head));
  });

  it("is refused before the wallet's first scan, which counts deposits from its own height on", async () => {
    await start(logsOf(KEPT));
    wallet();
    const s = strategy();
    arrive(world.head - 3n, 7n);
    expect(await fund(s.id, "max")).toMatchObject({ status: 409, body: { error: "deposits_unread" } });
    await vi.waitFor(() => expect(position()).toBe(world.head - 15n)); // the refusal had it scanned
    world.head += 40n;
    await tick();
    expect(credited()).toBe(7n * E18);
  });

  it("a refusal has the wallet read at once, so an idle wallet's next try goes through", async () => {
    await start(logsOf(KEPT));
    wallet();
    const s = strategy();
    arrive(world.head - 100n, 7n);
    await tick();
    world.head += 1_000n; // the state at the scan's position is pruned by now
    expect((await fund(s.id, "max")).status).toBe(409);
    await vi.waitFor(() => expect(position()).toBe(world.head - 15n));
    expect(await fund(s.id, "max")).toMatchObject({ status: 200, body: { added: (7n * E18).toString() } });
  });
});

describe("a wallet further behind than the nodes keep logs", () => {
  it("moves on without a word when the balances show that nothing arrived", async () => {
    await start(logsOf(KEPT), refusesLogs);
    wallet();
    await outage(397_000n);
    await tick();
    expect(position()).toBe(world.head - 15n);
    expect(scanGaps(app.store)).toEqual([]);
    expect(events("monitor.unchecked")).toEqual([]);
    expect(events("monitor.scan")).toEqual([]);
  });

  it("credits what the last blocks still show, and needs no gap when that explains the balance", async () => {
    await start(logsOf(KEPT), refusesLogs);
    wallet();
    strategy();
    await outage(397_000n, () => arrive(101_395_000n, 5n));
    await tick();
    expect(credited()).toBe(5n * E18);
    expect(scanGaps(app.store)).toEqual([]);
  });

  it("reads everything from a node that still has the logs", async () => {
    await start(logsOf(KEPT), refusesLogs, logsOf(10_000_000n));
    wallet();
    strategy();
    await outage(397_000n, () => arrive(101_100_000n, 6n));
    for (let i = 0; i < 6; i++) await tick();
    expect(credited()).toBe(6n * E18);
    expect(position()).toBe(world.head - 15n);
    expect(scanGaps(app.store)).toEqual([]);
  });

  it("never calls blocks gone while the node that may have them is down", async () => {
    await start(logsOf(KEPT), () => {
      throw new HttpFailure({ status: 503, body: "down" });
    });
    wallet();
    await outage(397_000n);
    const before = position();
    await tick();
    expect(position()).toBe(before);
    expect(scanGaps(app.store)).toEqual([]);
  });

  it("records only the unreadable part, with what the wallet holds beyond the books, and tells it once", async () => {
    await start(logsOf(KEPT), refusesLogs);
    const w = wallet();
    strategy();
    await outage(397_000n, () => {
      arrive(101_100_000n, 25n); // in the blocks nobody keeps
      arrive(101_395_000n, 5n); // still readable
    });
    const stored = app.store.getCursor(w.id);
    // The position and the gap are one write: if the gap can't be stored, the scan has not moved.
    const setKv = vi.spyOn(app.store, "setKv").mockImplementation((key) => {
      if (key === "scan-gaps") throw new Error("disk full");
    });
    await tick();
    expect(app.store.getCursor(w.id)).toBe(stored);
    expect(credited()).toBe(0n);
    setKv.mockRestore();

    for (let i = 0; i < 3; i++) await tick();
    expect(credited()).toBe(5n * E18);
    const [gap, ...more] = scanGaps(app.store);
    expect(more).toEqual([]);
    expect(gap).toMatchObject({ walletId: "w1", from: "100999986", above: [{ asset: USDT, amount: (25n * E18).toString() }], unclear: [] });
    expect(Number(gap!.to)).toBeGreaterThanOrEqual(101_386_998);
    expect(Number(gap!.to)).toBeLessThanOrEqual(101_387_000);
    expect(events("monitor.unchecked")).toHaveLength(1);
    expect(events("monitor.unchecked")[0]?.message).toMatch(/BNB w1 .*blocks 100999986 to .* holds more than the books know: 25 USDT\.$/);

    const { stuck } = await app.books.tick();
    expect(stuck).toMatchObject([{ reason: "deposits_unchecked", action: "dismiss", walletId: "w1", asset: USDT, amount: (25n * E18).toString() }]);
    expect(events("operation.stuck")).toEqual([]);
    const dismiss = (id: string) => server.inject({ method: "POST", url: `/api/diagnostics/scan-gaps/${encodeURIComponent(id)}/dismiss`, payload: {} });
    expect((await dismiss("gap:w1:5")).statusCode).toBe(404);
    expect((await dismiss(stuck[0]!.id)).statusCode).toBe(200);
    expect(app.books.last().stuck).toEqual([]);
  });

  it("a gap, then 'Use wallet balance', then newer deposits: every coin is credited once", async () => {
    await start(logsOf(KEPT), refusesLogs);
    wallet();
    const s = strategy();
    await outage(397_000n, () => arrive(101_100_000n, 25n));
    // Lands after the height the balances were read at, before the scan has moved: not part of the gap, found by the next scan.
    arrive(world.head - 3n, 7n);
    await tick();
    expect(scanGaps(app.store)[0]?.above).toEqual([{ asset: USDT, amount: (25n * E18).toString() }]);
    expect(credited()).toBe(0n);

    // The 7 are on the wallet and not scanned yet: only the 25 may be taken from the balance.
    expect(await fund(s.id, "max")).toMatchObject({ status: 200, body: { added: (25n * E18).toString() } });
    expect(scanGaps(app.store)).toEqual([]);
    world.head += 40n;
    arrive(world.head - 20n, 2n);
    for (let i = 0; i < 3; i++) await tick();
    expect(credited()).toBe(34n * E18);
    expect(credited()).toBe(held(WALLET, world.head));
    expect((await fund(s.id, "max")).status).toBe(400);
  });

  it("with coin that moved too, the tokens are read to the tip at once and the coin's blocks follow, with one gap", async () => {
    await start(logsOf(KEPT), refusesLogs);
    wallet();
    strategy();
    await outage(397_000n, () => {
      world.coin.set(101_000_100n, 1n);
      arrive(101_100_000n, 25n);
      arrive(101_395_000n, 5n);
    });
    await tick();
    expect(credited()).toBe(5n * E18);
    expect(position()).toBe(101_000_285n);
    world.head += 50n;
    arrive(world.head - 20n, 2n);
    await tick();
    expect(credited()).toBe(7n * E18);
    expect(position()).toBe(101_000_585n);
    expect(scanGaps(app.store)).toHaveLength(1);
    expect(events("monitor.unchecked")).toHaveLength(1);
    // The coin's old state is long gone; that must not keep the tokens, which are read, from being used.
    const s = app.store.listStrategies()[0]!;
    expect(await fund(s.id, (25n * E18).toString())).toMatchObject({ status: 200 });
    expect(credited()).toBe(32n * E18);
  });

  it("what was lost can be used by a strategy that takes any token, though the wallet never had that coin before", async () => {
    await start(logsOf(KEPT), refusesLogs);
    wallet();
    const s = strategy("w1", ["*"]);
    await outage(397_000n, () => arrive(101_100_000n, 25n));
    await tick();
    expect(await fund(s.id, "max")).toMatchObject({ status: 200, body: { added: (25n * E18).toString() } });
    expect(scanGaps(app.store)).toEqual([]);
  });

  it("a coin whose balance could not be read keeps the gap, and each coin is dismissed by itself", async () => {
    await start(logsOf(KEPT), refusesLogs);
    wallet();
    const s = strategy();
    world.mute.add("USDC");
    await outage(397_000n, () => arrive(101_100_000n, 25n));
    await tick();
    expect(scanGaps(app.store)).toMatchObject([{ above: [{ asset: USDT }], unclear: [USDC] }]);
    const { stuck } = await app.books.tick();
    expect(stuck.map((r) => [r.asset, r.amount])).toEqual([
      [USDT, (25n * E18).toString()],
      [USDC, null],
    ]);
    world.mute.clear();
    expect(await fund(s.id, "max")).toMatchObject({ status: 200 });
    const left = (await app.books.tick()).stuck;
    expect(left.map((r) => r.asset)).toEqual([USDC]);
    const res = await server.inject({ method: "POST", url: `/api/diagnostics/scan-gaps/${encodeURIComponent(left[0]!.id)}/dismiss`, payload: {} });
    expect(res.statusCode).toBe(200);
    expect(scanGaps(app.store)).toEqual([]);
  });

  it("a transfer's expected payout never explains the balance away, and its gap can't be dismissed while it is open", async () => {
    await start(logsOf(KEPT), refusesLogs);
    wallet();
    app.store.insertWallet({ id: "e1", chain: "ethereum", address: SECOND, label: "ETH", role: "deposit", secret: new Uint8Array(1) });
    const amount = (25n * E18).toString();
    const op = insertBridgeOp(app.store, {
      adapter: "relay",
      kind: "lane",
      sourceChain: "ethereum",
      destChain: "bsc",
      sourceWalletId: "e1",
      destWalletId: "w1",
      recipient: WALLET,
      sourceAsset: "0xdac17f958d2ee523a2206206994597c13d831ec7",
      destAsset: USDT,
      amount: "25000000",
      plan: { lane: { quote: { minOut: amount, outAmount: amount } } } as never,
      createdBy: "test",
    });
    app.store.db
      .prepare("UPDATE bridge_ops SET state = 'BRIDGE_PENDING', source_txs = ? WHERE id = ?")
      .run(JSON.stringify([{ label: "deposit", state: "confirmed", signed: {} }]), op.id);
    await outage(397_000n, () => arrive(101_100_000n, 25n)); // the owner's own, or the transfer's: nobody can say
    await tick();
    expect(scanGaps(app.store)).toMatchObject([{ above: [], unclear: [USDT] }]);
    const [row] = (await app.books.tick()).stuck.filter((r) => r.reason === "deposits_unchecked");
    expect(row).toMatchObject({ asset: USDT, amount: null });
    const dismiss = () => server.inject({ method: "POST", url: `/api/diagnostics/scan-gaps/${encodeURIComponent(row!.id)}/dismiss`, payload: {} });
    expect((await dismiss()).statusCode).toBe(409);
    app.store.db.prepare("UPDATE bridge_ops SET state = 'DELIVERED' WHERE id = ?").run(op.id);
    expect((await dismiss()).statusCode).toBe(200);
  });
});

describe("nodes behind the chain, and blocks that were replaced", () => {
  it("an empty answer of a node that has not seen the range yet is not believed", async () => {
    // The first node knows the head and serves no logs; the second serves them, a hundred blocks late.
    const [, late] = await start(refusesLogs, (p) => {
      const f = p[0] as { toBlock: Hex };
      return (logsOf(KEPT, 5_000n, true)(p) as { blockNumber: Hex }[]).filter((l) => BigInt(l.blockNumber) <= world.head - behind && BigInt(f.toBlock) > 0n);
    });
    let behind = 100n;
    late!.handlers.eth_blockNumber = () => toHex(world.head - behind);
    wallet();
    strategy();
    await tick();
    const before = position();
    arrive(world.head + 60n, 9n);
    world.head += 100n;
    await tick();
    expect(position()).toBe(before);
    behind = 0n;
    await tick();
    expect(credited()).toBe(9n * E18);
  });

  it("a log its node calls removed, or of a block outside the range, is an answer to ask again", async () => {
    let bad: object | null = { removed: true };
    await start((p) => (logsOf(KEPT, 5_000n, true)(p) as object[]).map((l) => ({ ...l, ...bad })));
    wallet();
    strategy();
    await tick();
    arrive(world.head + 5n, 9n);
    world.head += 100n;
    await tick();
    expect(credited()).toBe(0n);
    bad = { blockNumber: toHex(world.head) };
    await tick();
    expect(credited()).toBe(0n);
    bad = null;
    await tick();
    expect(credited()).toBe(9n * E18);
  });

  it("a deposit whose transaction moved to another block is the same deposit", async () => {
    await start(logsOf(KEPT));
    const w = wallet();
    strategy();
    await tick();
    arrive(world.head + 5n, 9n);
    const first = hash(world.transfers[0]!);
    world.head += 40n;
    await tick();
    expect(credited()).toBe(9n * E18);
    const d = app.store.listDeposits({ walletId: "w1", limit: 1, offset: 0 }).items[0]!;
    const again = { ...d, usdValue: null, blockNumber: (BigInt(d.blockNumber!) + 30n).toString(), logIndex: d.logIndex + 4 };
    expect(d.txHash).toBe(first);
    expect(app.store.insertDeposit(again)).toBeNull();
    expect(app.store.insertDeposit({ ...d, logIndex: d.logIndex + 1 })).not.toBeNull(); // another transfer of the same transaction
    expect(w.id).toBe("w1");
  });
});

describe("one wallet that can't be read", () => {
  it("is told once by name; the chain and its other wallets stay well, and the stuck list names the wallet", async () => {
    let bad = true;
    await start((p) => {
      const topics = (p[0] as { topics: string[] }).topics;
      if (bad && topics[2]!.endsWith(WALLET.slice(2))) throw new RpcError("upstream is overloaded", -32000);
      return logsOf(KEPT)(p);
    });
    wallet();
    wallet("w2", SECOND);
    await outage(100n);
    vi.useFakeTimers({ toFake: ["Date"] });
    // The scheduler's own rounds leave it alone for a while: the others may be scanned twenty times a second.
    const attempts = () => scans.mock.calls.filter(([address]) => address === WALLET).length;
    const scans = vi.spyOn(app.chains.get("bsc"), "scanDeposits");
    for (let i = 0; i < 5; i++) await app.monitor.tick("bsc", { scheduled: true });
    expect(attempts()).toBe(1);
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await app.monitor.tick("bsc", { scheduled: true });
    expect(attempts()).toBe(2);
    for (let i = 0; i < 4; i++) {
      expect(await tick()).toMatchObject({ ok: true });
      vi.setSystemTime(Date.now() + 30 * 60_000);
    }
    expect(position("w2")).toBe(world.head - 15n);
    expect(app.monitor.syncStatus().find((c) => c.chain === "bsc")).toMatchObject({ state: "error", error: null });
    // An on-demand engine stops when idle: never with a wallet's deposits unread.
    app.readiness.markStarted();
    app.readiness.report();
    vi.setSystemTime(Date.now() + 60_000);
    expect(app.readiness.report()).toMatchObject({ ready: false, idle: false });
    const told = events("monitor.scan");
    expect(told).toHaveLength(1);
    expect(told[0]?.message).toMatch(/^BNB w1: deposits can't be read, the other BNB Smart Chain wallets are fine: /);
    expect((await app.books.tick()).stuck).toMatchObject([{ id: "w1", reason: "scan_failing", walletId: "w1", chain: "bsc" }]);
    bad = false;
    await tick();
    expect(app.monitor.scanHealth()).toMatchObject([{ chain: "bsc", error: null }]);
    vi.useRealTimers();
  });
});
