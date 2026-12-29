import { DEFAULT_CROSS_CHAIN, ErrorReportQuery, splitDeposit, type BridgeOp, type ChainKey, type Strategy } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { relayStable } from "../../src/chains/relay/contracts.ts";
import { isRelayChain } from "../../src/engine/bridge-relay.ts";
import { getBridgeOp, transitionBridgeOp, type BridgeTxRecord } from "../../src/db/bridge-store.ts";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { errorReport } from "../../src/engine/error-report.ts";
import { readOwed } from "../../src/engine/owed.ts";
import { planDeposit, topUpFor } from "../../src/engine/planner.ts";
import { approveLanes, FakeRelay } from "./funder-rig.ts";
import { bootLanes, depositOf, deriveWallet, makeBasket, makeStrategy, seedToken, stable, stubLaneChains, withSeed, type LaneRig } from "./rig.ts";

// The incident of 2026-12-22 (ADR 0016): ten tokens at 10% on two chains, $5 sent, and the $2.48 that reached the second chain bought
// nothing because it was spread over five tokens at $0.50 with a smallest buy of $0.61.

const token = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const HOME = [1, 2, 3, 4, 5].map(token);
const AWAY = [11, 12, 13, 14, 15].map(token);
/** One buy's fee, USD: at a 1% limit the smallest buy is $0.6085. */
const FEE_USD = 0.006085;
let feeUsd = FEE_USD;

let rig: LaneRig;
let s: Strategy;
let relay: FakeRelay;
const store = () => rig.app.store;
const lane = (chain: ChainKey) => store().getWallet(s.lanes.find((l) => l.chain === chain)!.walletId)!;
const units = (chain: "ethereum" | "bsc", usd: number) => {
  const { decimals } = relayStable(chain, stable(chain, "USDT"))!;
  return BigInt(Math.round(usd * 1e6)) * 10n ** BigInt(decimals - 6);
};
const deposit = (chain: "ethereum" | "bsc", usd: number, note: string | null = null) => {
  const d = depositOf(rig.app, lane(chain), stable(chain, "USDT"), units(chain, usd), { note });
  planDeposit(store(), lane(chain), d);
};
/** Money of a transfer that arrived: the lane's own, not split again. */
const arrived = (usd: number) =>
  store().addCredit({
    strategyId: s.id,
    walletId: lane("bsc").id,
    depositId: null,
    asset: stable("bsc", "USDT"),
    amount: units("bsc", usd).toString(),
    simulated: false,
  });
const buys = (chain: ChainKey) =>
  store()
    .listExecutions({ strategyId: s.id, limit: 100, offset: 0 })
    .items.filter((e) => e.chain === chain)
    .map((e) => store().getExecution(e.id)!);
const usdOf = (amount: string) => Number(amount) / 1e18;
const state = async (chain: ChainKey) => (await rig.call<Strategy>("GET", `/api/strategies/${s.id}`)).body.state.lanes.find((l) => l.chain === chain)!;
const funder = () =>
  new LaneFunder({
    store: store(),
    prices: rig.app.prices,
    chains: rig.app.chains,
    scheduler: rig.app.scheduler,
    vault: rig.app.vault,
    bus: rig.app.bus,
    config: { allowLive: true },
    relay,
  });

async function world(over: Record<string, unknown> = {}) {
  rig = await bootLanes();
  for (const t of HOME) seedToken(rig.app, "ethereum", t, `E${Number(t)}`);
  for (const t of AWAY) seedToken(rig.app, "bsc", t, `B${Number(t)}`);
  await withSeed(rig);
  const home = await deriveWallet(rig, "ethereum");
  const basket = await makeBasket(rig, "ethereum", [
    ...HOME.map((t) => ({ token: t, weightBps: 1_000 })),
    ...AWAY.map((t) => ({ token: t, weightBps: 1_000, chain: "bsc" as const })),
  ]);
  s = await makeStrategy(rig, home.id, basket.id, {
    maxAssetsPerBuy: "auto",
    executionMode: "adaptive",
    catchUpBps: 0,
    maxFeePct: 1,
    unavailableFunds: "keep",
    schedule: { mode: "per_deposit" },
    ...over,
  });
  stubLaneChains(rig.app);
  const stub = vi.mocked(rig.app.chains.get).getMockImplementation()!;
  vi.mocked(rig.app.chains.get).mockImplementation((chain) => {
    const driver = stub(chain);
    if (chain !== "bsc") return driver;
    return { ...driver, estimateSwapFee: async () => BigInt(Math.round((feeUsd / 2_000) * 1e18)), estimateApprovalFee: async () => 0n };
  });
  vi.spyOn(rig.app.prices, "valueUsd").mockImplementation(async (chain, asset, amount) => {
    if (asset === "native") return (Number(amount) / 1e18) * 2_000;
    const coin = isRelayChain(chain) ? relayStable(chain, asset) : null;
    return coin ? Number(amount) / 10 ** coin.decimals : (Number(amount) / 1e18) * 10;
  });
  store().updateSettings({
    crossChain: { ...DEFAULT_CROSS_CHAIN, enabled: true, autoLanes: true, maxBridgeFeePct: 2, maxInTransitUsd: 10_000, dailyTransferUsd: 10_000 },
    tradingMode: "live",
  });
  approveLanes(store(), s.id);
  relay = new FakeRelay();
}

beforeEach(() => {
  feeUsd = FEE_USD;
  return world();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rig.close();
});

describe("a pot too thin for every token's share", () => {
  it("buys four with $2.48 while a buy's fee is under a cent, and the one left out first with the next money (ADR 0034)", async () => {
    // The smallest buy is $0.61, and at a fee of $0.0061 every one of them is worth making.
    arrived(2.475531);
    await rig.app.scheduler.tick();
    const first = buys("bsc");
    expect(new Set(first.map((e) => e.assetOut))).toEqual(new Set(AWAY.slice(0, 4)));
    expect(first.reduce((n, e) => n + BigInt(e.amountIn), 0n)).toBe(units("bsc", 2.475531));
    expect(readOwed(store(), `${s.id}:bsc`).get(AWAY[4]!)).toBeCloseTo(0.4951, 3);

    arrived(0.7);
    await rig.app.scheduler.tick();
    expect(
      buys("bsc")
        .filter((e) => !first.some((f) => f.id === e.id))
        .map((e) => e.assetOut),
    ).toEqual([AWAY[4]]);
  });

  it("buys one token with $4.95 where the limit allows four, once the fee is over a cent, and the next one with the next money (ADR 0024)", async () => {
    // The smallest buy is $1.22; one worth making, at a quarter of the fee limit, $4.88: the pot makes one.
    feeUsd = 0.0122;
    arrived(4.951062);
    await rig.app.scheduler.tick();
    const first = buys("bsc");
    expect(first.map((e) => e.assetOut)).toEqual([AWAY[0]]);
    expect(usdOf(first[0]!.amountIn)).toBeCloseTo(4.9511, 3);
    expect(first.reduce((n, e) => n + BigInt(e.amountIn), 0n)).toBe(units("bsc", 4.951062));
    const owed = readOwed(store(), `${s.id}:bsc`);
    for (const token of AWAY.slice(1)) expect(owed.get(token)).toBeCloseTo(0.9902, 3);
    expect([...owed.values()].reduce((a, b) => a + b, 0)).toBeCloseTo(0, 3);

    // $1.40 pays for one smallest buy and none worth making: one token, the first of those behind.
    arrived(1.4);
    await rig.app.scheduler.tick();
    expect(
      buys("bsc")
        .filter((e) => !first.some((f) => f.id === e.id))
        .map((e) => e.assetOut),
    ).toEqual([AWAY[1]]);
  });

  it("with a catch-up speed it buys four, as before ADR 0024: without the ledger a token left out would get no turn", async () => {
    await rig.close();
    await world({ catchUpBps: 3_000 });
    arrived(2.475531);
    await rig.app.scheduler.tick();
    expect(buys("bsc")).toHaveLength(4);
  });

  it("buys four of five once four are worth making", async () => {
    feeUsd = 0.0122;
    arrived(4 * 4.89);
    await rig.app.scheduler.tick();
    expect(new Set(buys("bsc").map((e) => e.assetOut))).toEqual(new Set(AWAY.slice(0, 4)));
    expect(readOwed(store(), `${s.id}:bsc`).get(AWAY[4]!)).toBeCloseTo(3.912, 3);
  });

  it('keeps every share with "all", as before', async () => {
    await rig.close();
    await world({ maxAssetsPerBuy: "all" });
    arrived(2.475531);
    await rig.app.scheduler.tick();
    expect(buys("bsc")).toEqual([]);
    expect((await state("bsc")).potWait).toMatchObject({ code: "size", haveUsd: 2.475531, needUsd: expect.closeTo(3.0425, 4) });
  });
});

describe("a move for a pot that would buy nothing on arrival", () => {
  // Leaving Ethereum takes about $1.14 at the 5% limit, so the smallest buy is made $3 here: what holds the move is the pot, not its cost.
  beforeEach(() => {
    feeUsd = 0.03;
    store().updateSettings({ crossChain: { ...store().getSettings().crossChain, maxBridgeFeePct: 5 } });
    approveLanes(store(), s.id);
  });

  it("waits where the money is, says what the pot needs, and goes once it is enough", async () => {
    deposit("ethereum", 6); // $3 for the other chain, $2.85 if moving it costs all it may
    expect(await funder().tick()).toMatchObject([{ outcome: "waiting" }]);
    expect(relay.asked).toHaveLength(0);
    const waits = await state("bsc");
    expect(waits.owed[0]?.wait).toMatchObject({ code: "pot", needUsd: expect.closeTo(3, 4), haveUsd: expect.closeTo(2.85, 4) });
    expect(waits.topUp).toMatchObject({ chain: "bsc", address: lane("bsc").address, coin: "USDT" });

    deposit("ethereum", 1);
    expect(await funder().tick()).toMatchObject([{ outcome: "started" }]);
  });

  it("counts only what can move now: a coin too small to move justifies no move of the other", async () => {
    const inUsdc = (usd: number) =>
      planDeposit(store(), lane("ethereum"), depositOf(rig.app, lane("ethereum"), stable("ethereum", "USDC"), units("ethereum", usd)));
    // $2.10 in USDT could move, $1.10 in USDC could not (from $1.14 at the 5% limit). Together they would buy a token ($3.04 on arrival);
    // the $2.10 alone would arrive as $2.00 and buy nothing.
    deposit("ethereum", 4.2);
    inUsdc(2.2);
    const f = funder();
    expect(await f.tick()).toMatchObject([{ outcome: "waiting" }, { outcome: "waiting", reason: expect.stringMatching(/^Waits until \$1\.14/) }]);
    expect(relay.asked).toHaveLength(0);
    const waits = (await state("bsc")).owed.map((o) => o.wait!).sort((a, b) => a.code.localeCompare(b.code));
    expect(waits).toMatchObject([
      { code: "pot", needUsd: expect.closeTo(3, 4), haveUsd: expect.closeTo(1.995, 4) },
      { code: "size", haveUsd: 1.1, needUsd: 1.14 },
    ]);
    inUsdc(0.4);
    expect(await f.tick()).toMatchObject([{ outcome: "started" }, { outcome: "started" }]);
  });

  it("counts what the pot there already holds", async () => {
    arrived(0.5);
    deposit("ethereum", 6);
    expect(await funder().tick()).toMatchObject([{ outcome: "started" }]);
  });

  it("asking changes nothing of why the lane really waits", async () => {
    arrived(0.3);
    await rig.app.scheduler.tick();
    const before = (await state("bsc")).potWait;
    expect(before).toMatchObject({ code: "size", haveUsd: 0.3 });
    deposit("ethereum", 0.2);
    await funder().tick();
    expect((await state("bsc")).potWait).toEqual(before);
  });
});

describe("the top-up of a waiting pot", () => {
  it("is a deposit that, split as deposits are, makes the pot buy", async () => {
    arrived(0.3);
    await rig.app.scheduler.tick();
    const { topUp } = await state("bsc");
    // $0.61 with 5% of room is $0.64: $0.34 missing, and half of what is sent there goes to the other chain.
    expect(topUp).toEqual({ chain: "bsc", address: lane("bsc").address, coin: "USDT", missingUsd: 0.34, depositUsd: 0.68 });
    deposit("bsc", topUp!.depositUsd);
    await rig.app.scheduler.tick();
    expect(buys("bsc")).toHaveLength(1);
    expect((await state("bsc")).topUp).toBeNull();
  });

  it("is always enough, whatever the share of deposits and the smallest deposit", () => {
    const row = store().getStrategy(s.id)!;
    for (let n = 1; n <= 400; n++) {
      const percentBps = 1 + ((n * 2_477) % 10_000);
      const wait = { haveUsd: (n % 7) / 10, needUsd: 0.61 + n / 37 };
      const t = topUpFor(store(), { ...row, percentBps, minDepositUsd: n % 3 ? null : 5 }, "bsc", "USDT", wait)!;
      const sent = (BigInt(Math.round(t.depositUsd * 100)) * 10_000n * BigInt(percentBps)) / 10_000n;
      const shares = [
        { chain: "ethereum" as const, bps: 5_000 },
        { chain: "bsc" as const, bps: 5_000 },
      ];
      const stays = Number(splitDeposit(sent, shares, "bsc").find((p) => p.chain === "bsc")!.amount) / 1e6;
      expect(wait.haveUsd + stays, `case ${n}`).toBeGreaterThanOrEqual(wait.needUsd);
      if (n % 3 === 0) expect(t.depositUsd).toBeGreaterThanOrEqual(5);
    }
  });

  it("with moves between chains off the whole deposit stays, so what is missing is what to send", () => {
    const row = { ...store().getStrategy(s.id)!, laneTransfers: false };
    const t = topUpFor(store(), row, "bsc", "USDT", { haveUsd: 0.3, needUsd: 0.6085 })!;
    expect(t.depositUsd).toBe(t.missingUsd);
  });
});

describe("a transfer that ended before its money left", () => {
  const ops = async () => (await rig.call<BridgeOp[]>("GET", `/api/crosschain/bridges?strategyId=${s.id}`)).body;
  const fail = (id: string, error: string, sourceTxs: BridgeTxRecord[] = []) =>
    transitionBridgeOp(store(), id, ["APPROVED"], { state: "FAILED", error, sourceTxs });
  /** As bridge.ts ends one whose deposit is proven never to have landed. */
  const neverLanded = (id: string) =>
    fail(id, "The deposit was replaced by another transaction and can never be mined. Nothing was deposited.", [
      { label: "deposit", state: "expired", sentAt: 1, signed: { hash: `0x${id}`, raw: "0x", validity: { nonce: 1 } } },
    ]);
  const start = async () => {
    const [r] = await funder().tick();
    if (r?.outcome !== "started") throw new Error(JSON.stringify(r));
    return r.opId;
  };

  it("is being tried again, then was, and is a failure when the switches let nobody to retry it", async () => {
    deposit("ethereum", 10);
    const first = await start();
    neverLanded(first);
    expect((await ops())[0]).toMatchObject({ state: "FAILED", retry: "pending" });
    store().updateSettings({ crossChain: { ...store().getSettings().crossChain, autoLanes: false } });
    expect((await ops())[0]?.retry).toBeNull();
    store().updateSettings({ crossChain: { ...store().getSettings().crossChain, autoLanes: true } });
    approveLanes(store(), s.id);
    const second = await start();
    const byId = new Map((await ops()).map((o) => [o.id, o]));
    expect(byId.get(first)?.retry).toBe("done");
    expect(byId.get(second)?.retry).toBeNull();
    expect(getBridgeOp(store(), first)?.state).toBe("FAILED");
  });

  it.each([
    "Gave up after 5 failed attempts: the node refused it. Nothing was deposited.",
    "The provider's transaction pays another recipient. Nothing was deposited.",
    "Source transactions kept expiring; nothing was deposited.",
  ])("any other failure is an error at once: %s", async (error) => {
    deposit("ethereum", 10);
    const approval: BridgeTxRecord = { label: "approve", state: "expired", sentAt: 1, signed: { hash: "0xa", raw: "0x", validity: { nonce: 1 } } };
    fail(await start(), error, [approval]);
    expect((await ops())[0]).toMatchObject({ state: "FAILED", retry: null, error });
    expect(errorReport(rig.app, ErrorReportQuery.parse({})).codes).toHaveLength(1);
  });

  it("the third in a row that never landed is an error with its text, and a delivered one starts the count again", async () => {
    deposit("ethereum", 10);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) {
        ids.push(await start());
        neverLanded(ids[i]!);
        const op = (await ops()).find((o) => o.id === ids[i])!;
        expect(op.retry).toBe(i < 2 ? "pending" : null);
        expect(op.error).toContain("never be mined");
        vi.setSystemTime(Date.now() + 3_600_000);
      }
      const delivered = await start();
      store().db.prepare("UPDATE bridge_ops SET state = 'DELIVERED' WHERE id = ?").run(delivered);
      deposit("ethereum", 10);
      const again = await start();
      neverLanded(again);
      expect((await ops()).find((o) => o.id === again)?.retry).toBe("pending");
    } finally {
      vi.useRealTimers();
    }
  });

  it("the first retry is immediate, then each waits longer, whatever failed", async () => {
    deposit("ethereum", 10);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const f = funder();
      const waited: number[] = [];
      for (let i = 0; i < 5; i++) {
        const from = Date.now();
        for (;;) {
          const [r] = await f.tick();
          if (r?.outcome === "started") {
            fail(r.opId, "Gave up after 5 failed attempts: the node refused it. Nothing was deposited.");
            break;
          }
          expect(r).toMatchObject({ outcome: "waiting", reason: expect.stringMatching(/^The last \d+ moves failed/) });
          vi.setSystemTime(Date.now() + 30_000);
        }
        waited.push((Date.now() - from) / 60_000);
      }
      expect(waited).toEqual([0, 0, 1, 2, 4]);
      expect((await state("ethereum")).owed.concat((await state("bsc")).owed)[0]?.wait?.at).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays a failure when the owner cancelled it", async () => {
    deposit("ethereum", 10);
    fail(await start(), "Cancelled by the owner; nothing was sent");
    expect((await ops())[0]).toMatchObject({ state: "FAILED", retry: null });
  });
});
