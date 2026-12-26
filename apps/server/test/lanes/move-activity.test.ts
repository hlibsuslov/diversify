import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityFeedPage, BridgeCapabilities, Deposit, DepositSplit, Overview, StreamEvent } from "@diversify/shared";
import type { ChainDriver } from "../../src/chains/types.ts";
import { getBridgeOp } from "../../src/db/bridge-store.ts";
import { releaseHeldDeposits } from "../../src/engine/lane-holds.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { ethUsdc, laneWorld, usd, type LaneWorld } from "./funder-rig.ts";
import { depositOf } from "./rig.ts";

// A move between a strategy's own chains is money the owner already has: never a new deposit, and listed as the move it is.

const FILL = `0x${"f1".repeat(32)}`;
const BSC_USDT = "0x55d398326f99059ff775485246999027b3197955";

let w: LaneWorld;
let seen: StreamEvent[];
const store = () => w.rig.app.store;

beforeEach(async () => {
  w = await laneWorld();
  seen = [];
  w.rig.app.bus.subscribe((e) => seen.push(e));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await w.rig.close();
});

/** A live transfer of 16 from Ethereum to BNB Smart Chain whose money transaction is signed: it holds its wallets. */
function transfer(state: string): string {
  const id = "op-1";
  store()
    .db.prepare(
      `INSERT INTO bridge_ops (id, state, adapter, kind, strategy_id, mode, source_chain, dest_chain, source_wallet_id, dest_wallet_id, recipient,
        source_asset, dest_asset, amount, plan, plan_hash, source_txs, dest_txs, attempts, next_check_at, created_by, approved_by, approved_at, created_at, updated_at)
       VALUES (?, ?, 'relay', 'lane', ?, 'live', 'ethereum', 'bsc', ?, ?, ?, ?, ?, ?, ?, 'h', ?, '[]', 0, 0, 'policy', 'owner', ?, ?, ?)`,
    )
    .run(
      id,
      state,
      w.strategy.id,
      w.eth.id,
      w.bsc.id,
      w.bsc.address,
      ethUsdc(),
      BSC_USDT,
      usd(16).toString(),
      JSON.stringify({ adapter: "relay", speed: "fast", minFinalityThreshold: 0, maxFee: "0", minReceive: "1", buy: null, maxWaitSec: 3600 }),
      JSON.stringify([{ label: "deposit", signed: { hash: "0xaa" }, state: "confirmed" }]),
      "2026-12-22T09:03:53.000Z",
      "2026-12-22T09:03:00.000Z",
      "2026-12-22T09:04:00.000Z",
    );
  return id;
}

const scanning = (deposits: { txHash: string; asset: string; amount: bigint }[]) =>
  ({
    kind: "evm",
    getSafeHeight: async () => 100n,
    setWatchedTokens: () => undefined,
    scanDeposits: async () => ({
      deposits: deposits.map((d, i) => ({ ...d, logIndex: i, from: "0xsolver", height: 50n, timestamp: Date.now() })),
      cursor: "100",
      probe: null,
    }),
  }) as unknown as ChainDriver;
async function scan(deposits: { txHash: string; asset: string; amount: bigint }[]) {
  vi.spyOn(w.rig.app.chains, "get").mockImplementation(() => scanning(deposits));
  vi.spyOn(w.rig.app.catalog, "decimals").mockResolvedValue(18);
  vi.spyOn(w.rig.app.catalog, "symbol").mockResolvedValue("USDT");
  await w.rig.app.monitor.tick("bsc");
}
const announced = () => seen.flatMap((e) => (e.type === "event" && e.event.type === "deposit" ? [e.event.message] : []));
const feed = async (query = "") => (await w.rig.call<ActivityFeedPage>("GET", `/api/activity/feed${query}`)).body;
const deposits24h = async () => (await w.rig.call<Overview>("GET", "/api/overview")).body.counts.deposits24h;

describe("money arriving from the strategy's own other chain", () => {
  it("seen before the transfer knows its transaction, is not announced or counted as a deposit", async () => {
    const id = transfer("BRIDGE_PENDING");
    const before = await deposits24h();
    await scan([{ txHash: FILL, asset: BSC_USDT, amount: 15n * 10n ** 18n }]);

    expect(announced()).toEqual([]);
    const streamed = seen.flatMap((e) => (e.type === "deposit" ? [e.deposit] : []));
    expect(streamed.map((d) => d.lane)).toEqual([{ moveId: null }]);
    expect(await deposits24h()).toBe(before);
    expect((await feed("?type=deposit")).items).toEqual([]);

    store().db.prepare("UPDATE deposits SET status = 'ignored', note = ? WHERE tx_hash = ?").run(`lane:${id}`, FILL);
    const all = await feed();
    expect(all.items.map((i) => i.kind)).toEqual(["move"]);
    const listed = (await w.rig.call<{ items: Deposit[] }>("GET", "/api/deposits")).body.items;
    expect(listed.map((d) => d.lane)).toEqual([{ moveId: id }]);
    expect(await deposits24h()).toBe(before);
  });

  it("that turns out to be the owner's own deposit is announced once the transfer lets it go", async () => {
    transfer("BRIDGE_PENDING");
    await scan([{ txHash: FILL, asset: BSC_USDT, amount: 10n * 10n ** 18n }]);
    expect(announced()).toEqual([]);

    store().db.prepare("UPDATE bridge_ops SET state = 'SETTLED'").run();
    releaseHeldDeposits(store());
    await scan([]);
    await scan([]);
    expect(announced()).toHaveLength(1);
  });
});

describe("a move in the activity feed", () => {
  it("leaves a lane's buy under the chain it was bought on, not the strategy's main chain", async () => {
    store().insertBatch({ id: "b-bsc", strategyId: w.strategy.id, basketId: null, totalUsd: 2.47, plan: { lane: "bsc" } });
    store().insertBatch({ id: "b-main", strategyId: w.strategy.id, basketId: null, totalUsd: 2.5, plan: {} });

    const ids = async (query: string) => (await feed(query)).items.flatMap((i) => (i.kind === "batch" ? [i.batch.id] : []));
    expect(await ids("?chain=bsc")).toEqual(["b-bsc"]);
    expect(await ids("?chain=ethereum")).toEqual(["b-main"]);
    expect(await ids("?type=buy&chain=bsc")).toEqual(["b-bsc"]);
  });

  it("is one row between the deposit it came from and the buy it paid for, with its steps", async () => {
    const deposit = depositOf(w.rig.app, w.eth, ethUsdc(), usd(40), { usdValue: 40 });
    planDeposit(store(), w.eth, deposit);
    const id = transfer("DELIVERED");
    store().db.prepare("UPDATE credits SET batch_id = ? WHERE deposit_id = ? AND reserved_for_lane = 'bsc'").run(`lane:${id}`, deposit.id);
    w.rig.app.bus.log("warn", "bridge.state", "arrived", { operationId: id, state: "DESTINATION_RECEIVED" });

    const [item] = (await feed("?type=move")).items;
    if (item?.kind !== "move") throw new Error("no move");
    expect(item.move.op.id).toBe(id);
    expect(item.move.depositIds).toEqual([deposit.id]);
    expect(item.move.steps.map((s) => s.key)).toEqual(["approved", "arrived"]);
    expect((await feed("?type=move&chain=bsc")).total).toBe(1);
    expect((await feed("?type=move&chain=solana")).total).toBe(0);
    expect((await feed(`?type=move&strategyId=${w.strategy.id}`)).total).toBe(1);
    expect((await feed("?type=failed")).total).toBe(0);
    expect((await w.rig.call<DepositSplit>("GET", `/api/deposits/${deposit.id}/split`)).body.moves).toEqual([
      { id, sourceChain: "ethereum", destChain: "bsc" },
    ]);
  });

  it("that the owner declined before anything was signed moved no money: not listed", async () => {
    const id = transfer("FAILED");
    store().db.prepare("UPDATE bridge_ops SET approved_by = NULL, source_tx_hash = NULL WHERE id = ?").run(id);
    expect(getBridgeOp(store(), id)?.state).toBe("FAILED");
    expect((await feed()).items.filter((i) => i.kind === "move")).toEqual([]);
  });
});

describe("the failed filter", () => {
  /** A transfer whose deposit is proven never to have landed, or whatever `label` and `state` say. */
  const ended = (id: string, state: string, tx = { label: "deposit", state: "expired" }) => {
    transfer(state);
    store()
      .db.prepare("UPDATE bridge_ops SET id = ?, source_txs = ? WHERE id = 'op-1'")
      .run(id, JSON.stringify([{ ...tx, signed: { hash: "0xaa" } }]));
  };
  const failed = async () => {
    const page = await feed("?type=failed");
    expect(page.total).toBe(page.items.length);
    return page.items.flatMap((i) => (i.kind === "move" ? [i.move.op.id] : [])).sort();
  };

  it("leaves out a transfer that was sent again, and keeps it in the whole list", async () => {
    ended("lost", "FAILED");
    expect(await failed()).toEqual(["lost"]);
    ended("again", "DELIVERED", { label: "deposit", state: "confirmed" });
    expect(await failed()).toEqual([]);
    expect((await feed("?type=move")).total).toBe(2);
  });

  it("keeps a failure nobody retries and every stop that needs the owner, whatever came after", async () => {
    ended("reverted", "FAILED", { label: "deposit", state: "failed" });
    ended("recovery", "RECOVERY_REQUIRED");
    ended("requote", "REQUOTE_REQUIRED");
    ended("after", "DELIVERED", { label: "deposit", state: "confirmed" });
    expect(await failed()).toEqual(["recovery", "requote", "reverted"]);
  });
});

describe("what the panel is told the caps have used", () => {
  it("is what the caps are checked with: by the day of approval, never an unanswered proposal", async () => {
    const usage = async () => (await w.rig.call<BridgeCapabilities>("GET", "/api/crosschain/capabilities")).body.laneUsage;
    const set = (state: string, createdAt: string, approvedAt: string | null) =>
      store().db.prepare("UPDATE bridge_ops SET state = ?, usd_value = 16, created_at = ?, approved_at = ?").run(state, createdAt, approvedAt);
    const [now, before] = [new Date().toISOString(), "2026-01-01T12:00:00.000Z"];
    transfer("PLANNED");
    set("PLANNED", now, null);
    expect(await usage()).toEqual({ inTransitUsd: 0, todayUsd: 0 });
    set("BRIDGE_PENDING", before, now);
    expect(await usage()).toEqual({ inTransitUsd: 16, todayUsd: 16 });
    set("DELIVERED", before, before);
    expect(await usage()).toEqual({ inTransitUsd: 0, todayUsd: 0 });
  });
});

describe("the stream", () => {
  it("says when a move changes, to whoever may read the stream, with nothing the list doesn't give", async () => {
    const id = transfer("BRIDGE_PENDING");
    await w.rig.server.listen({ port: 0, host: "127.0.0.1" });
    const port = (w.rig.server.server.address() as { port: number }).port;
    const abort = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/api/stream`, { signal: abort.signal });
    const reader = res.body!.getReader();
    await reader.read(); // the state it opens with
    w.rig.app.bus.log("warn", "bridge.state", "moved", { operationId: id, state: "BRIDGE_PENDING" });
    let text = "";
    while (!text.includes('"type":"move"')) text += new TextDecoder().decode((await reader.read()).value);
    abort.abort();
    const move = text
      .split("\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => JSON.parse(l.slice(6)) as StreamEvent)
      .find((e) => e.type === "move");
    expect(move).toMatchObject({ type: "move", move: { id, state: "BRIDGE_PENDING" } });
    expect(JSON.stringify(move)).not.toContain('"secret"');
  });
});
