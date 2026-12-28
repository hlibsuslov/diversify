import { DEFAULT_CROSS_CHAIN, firstMinuteWhere, isUsMarketOpen, type ChainKey, type Strategy } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { relayStable } from "../../src/chains/relay/contracts.ts";
import { isRelayChain } from "../../src/engine/bridge-relay.ts";
import { type GasSample, MAX_GAS_SAMPLES } from "../../src/engine/gas-history.ts";
import { beforeMarketCloses } from "../../src/engine/gas-wait.ts";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { settleUnspent } from "../../src/engine/settlement.ts";
import { approveLanes, FakeRelay } from "./funder-rig.ts";
import { bootLanes, depositOf, deriveWallet, makeBasket, makeStrategy, seedToken, stable, stubLaneChains, withSeed, type LaneRig } from "./rig.ts";

// ADR 0025: a strategy may let a batch that is due wait, for up to 12 hours, for a cheaper network fee on a chain with costly gas.

const token = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const HOME = [1, 2].map(token);
const AWAY = [11, 12].map(token);
const H = 3_600_000;

let rig: LaneRig;
let s: Strategy;
let relay: FakeRelay;
const store = () => rig.app.store;
const row = () => store().getStrategy(s.id)!;
const lane = (chain: ChainKey) => store().getWallet(s.lanes.find((l) => l.chain === chain)!.walletId)!;
const units = (chain: "ethereum" | "bsc", usd: number) => {
  const { decimals } = relayStable(chain, stable(chain, "USDT"))!;
  return BigInt(Math.round(usd * 1e6)) * 10n ** BigInt(decimals - 6);
};
/** Money of the lane's own: a deposit's share, or a transfer that arrived. */
const credit = (chain: "ethereum" | "bsc", usd: number) =>
  store().addCredit({
    strategyId: s.id,
    walletId: lane(chain).id,
    depositId: null,
    asset: stable(chain, "USDT"),
    amount: units(chain, usd).toString(),
    simulated: false,
  });
const buys = (chain: ChainKey) =>
  store()
    .listExecutions({ strategyId: s.id, limit: 100, offset: 0 })
    .items.filter((e) => e.chain === chain);
const state = async (chain: ChainKey) => (await rig.call<Strategy>("GET", `/api/strategies/${s.id}`)).body.state.lanes.find((l) => l.chain === chain)!;
const waitKey = () => `gasWait:${s.id}`;

/** Two days of Ethereum's base fee at 0.1 gwei, one sample every 10 minutes, ending now at `last`. */
function gas(last: number, chain = "ethereum", endS = Math.floor(Date.now() / 1000)): void {
  const samples: GasSample[] = [];
  for (let t = endS - 2 * 86_400; t < endS; t += 600) samples.push([t, 0.1]);
  samples.push([endS, last]);
  store().setKv(`gasHistory:${chain}`, samples.slice(-MAX_GAS_SAMPLES));
}

async function world(over: Record<string, unknown> = {}) {
  rig = await bootLanes();
  for (const t of HOME) seedToken(rig.app, "ethereum", t, `E${Number(t)}`);
  for (const t of AWAY) seedToken(rig.app, "bsc", t, `B${Number(t)}`);
  await withSeed(rig);
  const home = await deriveWallet(rig, "ethereum");
  const basket = await makeBasket(rig, "ethereum", [
    ...HOME.map((t) => ({ token: t, weightBps: 2_500 })),
    ...AWAY.map((t) => ({ token: t, weightBps: 2_500, chain: "bsc" as const })),
  ]);
  s = await makeStrategy(rig, home.id, basket.id, { maxAssetsPerBuy: "all", catchUpBps: 0, schedule: { mode: "per_deposit" }, ...over });
  stubLaneChains(rig.app);
  vi.spyOn(rig.app.prices, "valueUsd").mockImplementation(async (chain, asset, amount) => {
    if (asset === "native") return (Number(amount) / 1e18) * 2_000;
    const coin = isRelayChain(chain) ? relayStable(chain, asset) : null;
    return coin ? Number(amount) / 10 ** coin.decimals : (Number(amount) / 1e18) * 10;
  });
  store().updateSettings({
    crossChain: { ...DEFAULT_CROSS_CHAIN, enabled: true, autoLanes: true, maxBridgeFeePct: 5, maxInTransitUsd: 10_000, dailyTransferUsd: 10_000 },
    tradingMode: "live",
  });
  approveLanes(store(), s.id);
  relay = new FakeRelay();
}

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rig.close();
});

describe("a strategy that never asked for it", () => {
  beforeEach(() => world());

  it("is saved with the wait off and buys at any fee, as before", async () => {
    expect(s.gasWaitHours).toBe(0);
    gas(0.5);
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(2);
    expect(store().getKv(waitKey())).toBeNull();
  });

  it("a strategy stored before the setting existed opens with it off", async () => {
    const stored = store().db.prepare("SELECT config FROM strategies WHERE id = ?").get(s.id) as { config: string };
    const { gasWaitHours: _, ...before } = JSON.parse(stored.config) as Record<string, unknown>;
    store().db.prepare("UPDATE strategies SET config = ? WHERE id = ?").run(JSON.stringify(before), s.id);
    expect(row().gasWaitHours).toBe(0);
    expect((await rig.call<Strategy>("GET", `/api/strategies/${s.id}`)).body.gasWaitHours).toBe(0);
  });

  it("the setting is 0 to 12 whole hours, and an edit that leaves it out keeps it", async () => {
    const put = (patch: Record<string, unknown>) => {
      const { id: _id, state: _state, lanes: _lanes, lifecycle: _l, closedAt: _c, chain: _chain, ...body } = { ...s } as Record<string, unknown>;
      return rig.call<Strategy>("PUT", `/api/strategies/${s.id}`, { ...body, ...patch });
    };
    expect((await put({ gasWaitHours: 13 })).status).toBe(400);
    expect((await put({ gasWaitHours: 1.5 })).status).toBe(400);
    const on = await put({ gasWaitHours: 12 });
    expect([on.status, on.body.gasWaitHours]).toEqual([200, 12]);
    const kept = await put({ gasWaitHours: undefined, name: "Renamed" });
    expect([kept.status, kept.body.name, kept.body.gasWaitHours]).toEqual([200, "Renamed", 12]);
    expect((await put({ gasWaitHours: 0 })).body.gasWaitHours).toBe(0);
  });
});

describe("a strategy that waits up to 12 hours", () => {
  beforeEach(() => world({ gasWaitHours: 12 }));

  it("holds Ethereum's batch while the fee is above its 7-day median, says why and until when, and buys the other lane at once", async () => {
    gas(0.5);
    const before = Date.now();
    credit("ethereum", 50);
    credit("bsc", 50);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toEqual([]);
    expect(buys("bsc")).toHaveLength(2);
    const eth = await state("ethereum");
    const until = Date.parse(eth.potWait!.at!);
    expect(eth.potWait).toMatchObject({ code: "gas", haveUsd: 50 });
    expect(until).toBeGreaterThanOrEqual(before + 12 * H);
    expect(until).toBeLessThanOrEqual(Date.now() + 12 * H);
    expect((await rig.call<Strategy>("GET", `/api/strategies/${s.id}`)).body.state.waitingReason).toMatch(
      /^Waiting for a cheaper network fee on Ethereum: 0\.50 gwei now; it buys at 0\.10 or lower, or at \d{4}-\d\d-\d\d \d\d:\d\d UTC at the latest$/,
    );

    // The fee falls to the median: bought on the next tick.
    gas(0.1);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(2);
    expect((await state("ethereum")).potWait).toBeNull();
  });

  it("does not wait without a day of samples, without any, or when the fee is not dear", async () => {
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(2);

    store().setKv("gasHistory:ethereum", [
      [Math.floor(Date.now() / 1000) - 3600, 0.1],
      [Math.floor(Date.now() / 1000), 0.5],
    ]);
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(4);

    gas(0.09);
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(6);
  });

  it("never waits on a chain whose gas is not costly, whatever its samples say", async () => {
    gas(0.5, "bsc");
    credit("bsc", 50);
    await rig.app.scheduler.tick();
    expect(buys("bsc")).toHaveLength(2);
  });

  it("the time it ends is kept in the database, never moves later, and ends the wait whatever the fee", async () => {
    gas(0.5);
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    const { since } = store().getKv<{ since: number }>(waitKey())!;
    const until = (await state("ethereum")).potWait!.at;

    // More money, more ticks, a restart of the scheduler's memory: the same moment.
    credit("ethereum", 10);
    rig.app.scheduler.forget(s.id);
    await rig.app.scheduler.tick();
    await rig.app.scheduler.tick();
    expect(store().getKv<{ since: number }>(waitKey())!.since).toBe(since);
    expect((await state("ethereum")).potWait).toMatchObject({ code: "gas", at: until, haveUsd: 60 });

    // Eleven hours on, the same moment still; an hour later the fee is as dear and the batch is bought.
    vi.useFakeTimers({ now: since + 11 * H, toFake: ["Date"] });
    gas(0.5);
    await rig.app.scheduler.tick();
    expect((await state("ethereum")).potWait).toMatchObject({ code: "gas", at: until });
    expect(buys("ethereum")).toEqual([]);
    vi.setSystemTime(since + 12 * H);
    gas(0.5);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(2);
  });

  it("the next batch gets a wait of its own, counted from when it was due", async () => {
    gas(0.5);
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    const first = store().getKv<{ since: number }>(waitKey())!.since;
    vi.useFakeTimers({ now: first + 12 * H, toFake: ["Date"] });
    gas(0.5);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(2);

    vi.setSystemTime(first + 30 * H);
    gas(0.5);
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(2);
    expect(store().getKv<{ since: number }>(waitKey())!.since).toBe(first + 30 * H);
    expect((await state("ethereum")).potWait).toMatchObject({ code: "gas", at: new Date(first + 42 * H).toISOString() });
  });

  it("a clock set back, or a stored time ahead of the clock, starts no wait longer than 12 hours", async () => {
    gas(0.5);
    store().setKv(waitKey(), { since: Date.now() + 40 * H });
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    expect(Date.parse((await state("ethereum")).potWait!.at!)).toBeLessThanOrEqual(Date.now() + 12 * H);
  });

  it('"buy now" by the owner or a key buys at once, and so does switching the wait off', async () => {
    gas(0.5);
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toEqual([]);
    expect(await rig.app.scheduler.run(row(), "owner")).toHaveLength(2);

    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(2);
    expect(await rig.app.scheduler.run(row(), "agent")).toHaveLength(2);

    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(4);
    store().db.prepare("UPDATE strategies SET config = json_set(config, '$.gasWaitHours', 0) WHERE id = ?").run(s.id);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(6);
  });

  it("holds no transfer between lanes: money owed to the other chain leaves a lane that waits, and money moves to one", async () => {
    const funder = new LaneFunder({
      store: store(),
      prices: rig.app.prices,
      chains: rig.app.chains,
      scheduler: rig.app.scheduler,
      vault: rig.app.vault,
      bus: rig.app.bus,
      config: { allowLive: true },
      relay,
    });
    gas(0.5);
    // $100 on Ethereum: $50 is its own and waits for the fee, $50 is BNB Smart Chain's and moves.
    planDeposit(store(), lane("ethereum"), depositOf(rig.app, lane("ethereum"), stable("ethereum", "USDT"), units("ethereum", 100)));
    await rig.app.scheduler.tick();
    expect((await state("ethereum")).potWait).toMatchObject({ code: "gas" });
    expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);

    // And towards the lane that waits: $50 of a deposit on BNB Smart Chain is Ethereum's.
    planDeposit(store(), lane("bsc"), depositOf(rig.app, lane("bsc"), stable("bsc", "USDT"), units("bsc", 100)));
    const outcomes = await funder.tick();
    expect(outcomes.some((o) => o.outcome === "started")).toBe(true);
    expect(buys("ethereum")).toEqual([]);
  });
});

describe("with a threshold and a clock", () => {
  it("a pot under its threshold waits for its size, not for the fee; the wait for the fee starts when it is reached", async () => {
    await world({ gasWaitHours: 12, schedule: { mode: "threshold", minBatchUsd: 100 } });
    gas(0.5);
    credit("ethereum", 60);
    await rig.app.scheduler.tick();
    expect((await state("ethereum")).potWait).toMatchObject({ code: "size" });
    expect(store().getKv(waitKey())).toBeNull();
    credit("ethereum", 60);
    const reached = Date.now();
    await rig.app.scheduler.tick();
    const wait = (await state("ethereum")).potWait!;
    expect(wait.code).toBe("gas");
    expect(Date.parse(wait.at!)).toBeGreaterThanOrEqual(reached + 12 * H);
  });

  it("a calendar run that is not due waits for its time; once due it waits for the fee, 12 hours from then at most", async () => {
    await world({ gasWaitHours: 12, schedule: { mode: "calendar", every: "day", times: ["09:00"] } });
    gas(0.5);
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    const next = (await state("ethereum")).potWait!;
    expect(next.code).toBe("nextBuy");
    expect(store().getKv(waitKey())).toBeNull();

    const due = Date.parse(next.at!);
    vi.useFakeTimers({ now: due + 60_000, toFake: ["Date"] });
    gas(0.5);
    await rig.app.scheduler.tick();
    expect((await state("ethereum")).potWait).toMatchObject({ code: "gas", at: new Date(due + 60_000 + 12 * H).toISOString() });
    vi.setSystemTime(due + 60_000 + 12 * H);
    gas(0.5);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(2);
    // The next run is the next day's, as the schedule has it: the wait moved this buy, not the clock.
    expect(Date.parse((await rig.call<Strategy>("GET", `/api/strategies/${s.id}`)).body.state.nextRunAt!)).toBe(due + 24 * H);
  });
});

describe("an interval schedule keeps its own times", () => {
  it("daily at 09:00: bought 12 hours late at most, and the next run is 09:00 the next day, once", async () => {
    await world({ gasWaitHours: 12, schedule: { mode: "interval", every: "day", atUtc: "09:00", weekday: 1 } });
    gas(0.5);
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    const due = Date.parse((await state("ethereum")).potWait!.at!);
    expect(new Date(due).toISOString().slice(11, 16)).toBe("09:00");
    vi.useFakeTimers({ now: due + 60_000, toFake: ["Date"] });
    gas(0.5);
    await rig.app.scheduler.tick();
    expect((await state("ethereum")).potWait).toMatchObject({ code: "gas", at: new Date(due + 60_000 + 12 * H).toISOString() });
    vi.setSystemTime(due + 60_000 + 12 * H);
    gas(0.5);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(2);
    const next = async () => Date.parse((await rig.call<Strategy>("GET", `/api/strategies/${s.id}`)).body.state.nextRunAt!);
    expect(await next()).toBe(due + 24 * H);
    // Money that comes after the late buy waits for that run: no second buy today, none skipped tomorrow.
    credit("ethereum", 50);
    gas(0.1);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(2);
    expect((await state("ethereum")).potWait).toMatchObject({ code: "nextBuy", at: new Date(due + 24 * H).toISOString() });
    vi.setSystemTime(due + 24 * H + 60_000);
    gas(0.1);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(4);
    expect(await next()).toBe(due + 48 * H);
  });

  it("hourly: the runs that fall inside a wait are one buy, and the hour after it is bought on its minute", async () => {
    await world({ gasWaitHours: 12, schedule: { mode: "interval", every: "hour", atUtc: "00:05", weekday: 1 } });
    gas(0.5);
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    const due = Date.parse((await state("ethereum")).potWait!.at!);
    vi.useFakeTimers({ now: due + 60_000, toFake: ["Date"] });
    gas(0.5);
    await rig.app.scheduler.tick();
    expect((await state("ethereum")).potWait).toMatchObject({ code: "gas" });
    // Three hours and a half on the fee is at the median: one batch for the four runs that were due.
    vi.setSystemTime(due + 3.5 * H);
    credit("ethereum", 30);
    gas(0.1);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(2);
    expect(Date.parse((await rig.call<Strategy>("GET", `/api/strategies/${s.id}`)).body.state.nextRunAt!)).toBe(due + 4 * H);
  });
});

describe("money waits once", () => {
  beforeEach(() => world({ gasWaitHours: 12 }));

  it("money that waited its 12 hours and came back from a refused buy is not held for 12 hours more", async () => {
    gas(0.5);
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    const { since } = store().getKv<{ since: number }>(waitKey())!;
    vi.useFakeTimers({ now: since + 12 * H, toFake: ["Date"] });
    gas(0.5);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(2);
    // The fee is still dear: one buy is refused and its money goes back to the pot, kept for its token.
    const refused = buys("ethereum")[0]!;
    store().transaction(() => settleUnspent(store(), store().transitionExecution(refused.id, ["pending"], { status: "failed" })!, "fee_limit"));
    vi.setSystemTime(since + 12 * H + 5 * 60_000);
    gas(0.5);
    await rig.app.scheduler.tick();
    expect((await state("ethereum")).potWait?.code).not.toBe("gas");
    expect(buys("ethereum")).toHaveLength(3);
  });

  it("given back to the whole pot (policy redistribute) it is not held again either; new money beside it is", async () => {
    store().db.prepare("UPDATE strategies SET config = json_set(config, '$.unavailableFunds', 'redistribute') WHERE id = ?").run(s.id);
    gas(0.1);
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(2);
    const refused = buys("ethereum")[0]!;
    store().transaction(() => settleUnspent(store(), store().transitionExecution(refused.id, ["pending"], { status: "failed" })!, "slippage"));
    gas(0.5);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(4);

    const again = buys("ethereum").find((e) => e.status === "pending")!;
    store().transaction(() => settleUnspent(store(), store().transitionExecution(again.id, ["pending"], { status: "failed" })!, "slippage"));
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(4);
    expect((await state("ethereum")).potWait).toMatchObject({ code: "gas" });
  });

  it("a wait whose pot left without a batch (withdrawn) is not the next deposit's: that one waits its own 12 hours", async () => {
    gas(0.5);
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    expect((await state("ethereum")).potWait?.code).toBe("gas");
    store().db.prepare("DELETE FROM credits WHERE strategy_id = ?").run(s.id);
    const later = Date.now() + 72 * H;
    vi.useFakeTimers({ now: later, toFake: ["Date"] });
    gas(0.5);
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toEqual([]);
    expect((await state("ethereum")).potWait).toMatchObject({ code: "gas", at: new Date(later + 12 * H).toISOString() });
  });
});

describe("a batch that buys stocks", () => {
  const open = (at: Date) => isUsMarketOpen(at);
  // Wednesday 2026-12-09: the regular session is 14:30 to 21:00 UTC.
  const at = (iso: string) => new Date(iso);

  it("is held no later than half an hour before the session ends", () => {
    expect(new Date(beforeMarketCloses(open, at("2026-12-09T15:00:00Z"))).toISOString()).toBe("2026-12-09T20:30:00.000Z");
    // Closed now: the session the stock legs wait for is the next one.
    expect(new Date(beforeMarketCloses(open, at("2026-12-09T08:00:00Z"))).toISOString()).toBe("2026-12-09T20:30:00.000Z");
    expect(new Date(beforeMarketCloses(open, at("2026-12-09T22:00:00Z"))).toISOString()).toBe("2026-12-10T20:30:00.000Z");
  });

  it("with stocks in the batch the wait ends before the close; in the last half hour there is none", async () => {
    await world({ gasWaitHours: 12, pricingPolicy: "STRICT_MARKET_HOURS" });
    for (const t of HOME) store().db.prepare("UPDATE tokens SET asset_class = 'stock' WHERE chain = 'ethereum' AND address = ?").run(t);
    // From the next session's opening: an hour after "now" is past the close when now is late in a session.
    const opens = firstMinuteWhere(
      firstMinuteWhere(new Date(), (t) => !open(t)),
      open,
    );
    const closes = firstMinuteWhere(opens, (t) => !open(t));
    vi.useFakeTimers({ now: opens.getTime() + H, toFake: ["Date"] });
    gas(0.5);
    credit("ethereum", 50);
    await rig.app.scheduler.tick();
    expect((await state("ethereum")).potWait).toMatchObject({ code: "gas", at: new Date(closes.getTime() - 30 * 60_000).toISOString() });

    vi.setSystemTime(closes.getTime() - 20 * 60_000);
    gas(0.5);
    await rig.app.scheduler.tick();
    expect(buys("ethereum")).toHaveLength(2);
  });
});
