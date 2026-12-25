import type { DepositSplit, LaneWait, Strategy } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import { buildServer } from "../../src/api/http.ts";
import { loadConfig } from "../../src/config.ts";
import { RelayError } from "../../src/chains/relay/client.ts";
import { listBridgeOps } from "../../src/db/bridge-store.ts";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { ethUsdc, FakeRelay, laneWorld, usd, type LaneWorld } from "./funder-rig.ts";
import { depositOf, stubLaneChains } from "./rig.ts";

// Why owed money waits is the funder's own last word, everywhere it is shown: a code with figures, the same after a restart, gone once
// it no longer applies.

let w: LaneWorld;
let relay: FakeRelay;
let clock = 0;
const store = () => w.rig.app.store;
const funder = () =>
  new LaneFunder({
    store: store(),
    prices: w.rig.app.prices,
    chains: w.rig.app.chains,
    scheduler: w.rig.app.scheduler,
    vault: w.rig.app.vault,
    bus: w.rig.app.bus,
    config: { allowLive: true },
    relay,
    now: () => clock,
  });
const deposit = (n: number) => {
  const d = depositOf(w.rig.app, w.eth, ethUsdc(), usd(n));
  planDeposit(store(), w.eth, d);
  return d.id;
};
const owed = async (): Promise<LaneWait | undefined> =>
  (await w.rig.call<Strategy>("GET", `/api/strategies/${w.strategy.id}`)).body.state.lanes.find((l) => l.chain === "bsc")?.owed[0];
const settings = (over: Record<string, unknown>) => store().updateSettings({ crossChain: { ...store().getSettings().crossChain, ...over } });

beforeEach(async () => {
  w = await laneWorld();
  relay = new FakeRelay();
  clock = Date.now();
});
afterEach(() => w.rig.close());

describe("a quote over the owner's limit", () => {
  it("is what the strategy and the deposit say, with its cost and the next check, until the sum or the limit changes", async () => {
    relay.options = { costBps: 80 };
    const id = deposit(40);
    expect((await owed())?.wait?.code).toBe("ready");
    await funder().tick();
    const seen = await owed();
    expect(seen?.reason).toMatch(/costs 0\.8/);
    // $0.128 kept by the quote and the $0.00342 of network fee it names.
    expect(seen?.wait).toMatchObject({
      code: "fee",
      haveUsd: 16,
      costUsd: expect.closeTo(0.1314, 4),
      costPct: expect.closeTo(0.821, 3),
      limitPct: 0.5,
      at: new Date(clock + 600_000).toISOString(),
    });
    const split = (await w.rig.call<DepositSplit>("GET", `/api/deposits/${id}/split`)).body.strategies[0]?.parts.find((p) => p.status === "held");
    expect(split).toMatchObject({ reason: seen?.reason, wait: seen?.wait });
    // The same words while the funder waits to ask again, and nobody is asked meanwhile.
    expect(await funder().tick()).toMatchObject([{ outcome: "waiting", reason: seen?.reason }]);
    expect(relay.asked).toHaveLength(1);

    // A new limit makes it stale at once.
    settings({ maxBridgeFeePct: 1 });
    expect((await owed())?.wait?.code).toBe("ready");
    settings({ maxBridgeFeePct: 0.5 });
    expect((await owed())?.wait?.code).toBe("fee");
    // So does more money.
    deposit(10);
    expect((await owed())?.wait?.code).toBe("ready");
  });

  it("reads the same after a restart", async () => {
    relay.options = { costBps: 80 };
    deposit(40);
    await funder().tick();
    const before = await owed();
    const env = { DIVERSIFY_DATA_DIR: w.rig.dir, DIVERSIFY_CHAINS: "mock,ethereum,bsc,solana", DIVERSIFY_AUTH: "none", DIVERSIFY_ALLOW_LIVE: "true" };
    const app = await createApp(loadConfig(env));
    stubLaneChains(app); // prices of its own, as the first one has
    // The restarted app starts locked: that is what holds the money, and once unlocked it is the stored reason again.
    const server = await buildServer(app);
    const read = async () => {
      const res = await server.inject({ method: "GET", url: `/api/strategies/${w.strategy.id}` });
      return (res.json() as Strategy).state.lanes.find((l) => l.chain === "bsc")?.owed[0];
    };
    expect((await read())?.wait?.code).toBe("locked");
    Object.defineProperty(app.vault, "unlocked", { value: true });
    const after = await read();
    expect({ reason: after?.reason, wait: after?.wait }).toEqual({ reason: before?.reason, wait: before?.wait });
    await server.close();
    app.stop();
  });

  it("is forgotten once the money has moved", async () => {
    relay.options = { costBps: 80 };
    deposit(40);
    await funder().tick();
    relay.options = {};
    clock += 11 * 60_000;
    expect(await funder().tick()).toMatchObject([{ outcome: "started" }]);
    expect(await owed()).toBeUndefined();
    expect(store().getKv(`lane-waits:${w.strategy.id}`)).toBeNull();
  });
});

describe("each thing that holds owed money has its own code", () => {
  it("a provider that doesn't answer, with the next try", async () => {
    relay.error = new Error("503");
    deposit(40);
    await funder().tick();
    const wait = (await owed())?.wait;
    expect(wait?.code).toBe("provider");
    expect(Date.parse(wait?.at ?? "")).toBeGreaterThan(clock);
  });

  it("a payout Relay could not make: the reason says so, nothing is signed, and it is asked again later, each time later", async () => {
    relay.error = new RelayError(
      "http",
      "Relay could not pay the receiving wallet when it tried the transfer (Blacklistable: account is blacklisted): the coin or the chain refuses that payment. Nothing was sent",
      { status: 400, errorCode: "DESTINATION_TX_FAILED" },
    );
    deposit(40);
    expect(await funder().tick()).toMatchObject([{ outcome: "waiting" }]);
    const first = await owed();
    expect(first?.reason).toMatch(/^Relay's quote failed: Relay could not pay the receiving wallet .*account is blacklisted/);
    expect(first?.wait?.code).toBe("provider");
    const pause = Date.parse(first?.wait?.at ?? "") - clock;
    expect(pause).toBeGreaterThan(0);
    // Before its time nobody is asked; after it, once, and the next pause is longer.
    const asked = relay.asked.length;
    await funder().tick();
    expect(relay.asked.length).toBe(asked);
    clock += pause + 1;
    await funder().tick();
    expect(relay.asked.length).toBe(asked + 1);
    expect(Date.parse((await owed())?.wait?.at ?? "") - clock).toBeGreaterThan(pause);
    expect(listBridgeOps(store())).toEqual([]);
  });

  it("too small: what is there, what it takes and what it would cost", async () => {
    deposit(10);
    const o = await owed();
    expect(o?.wait).toMatchObject({ code: "size", haveUsd: 4, needUsd: o?.minTransferUsd, limitPct: 0.5 });
    expect(o?.wait?.costUsd).toBeGreaterThan(0);
  });

  it.each([
    ["off", () => settings({ autoLanes: false })],
    ["stopped", () => store().updateSettings({ killSwitch: true })],
    ["paper", () => store().updateSettings({ tradingMode: "paper" })],
    ["paused", () => store().setStrategyEnabled(w.strategy.id, false)],
    ["inTransitCap", () => settings({ maxInTransitUsd: 5 })],
    ["cap", () => settings({ dailyTransferUsd: 5 })],
  ] as const)("%s", async (code, hold) => {
    deposit(40);
    hold();
    expect((await owed())?.wait?.code).toBe(code);
    await funder().tick();
    expect(relay.asked).toHaveLength(0);
    expect((await owed())?.wait?.code).toBe(code);
  });
});

describe("a lane's pot", () => {
  it("says what it has and what it buys from, the same after a restart, and nothing when it is empty", async () => {
    const s = store().getStrategy(w.strategy.id)!;
    store().saveStrategy(s.id, s.chain, { ...s, schedule: { mode: "threshold", minBatchUsd: 50 } } as never);
    deposit(40);
    await w.rig.app.scheduler.run(store().getStrategy(w.strategy.id)!, false);
    const lanes = async () => (await w.rig.call<Strategy>("GET", `/api/strategies/${w.strategy.id}`)).body.state.lanes;
    const [eth, bsc] = await lanes();
    expect(eth?.potWait).toMatchObject({ code: "size", haveUsd: 24, needUsd: 50 });
    expect(bsc?.potWait).toBeNull();
    expect(store().getKv(`pot-wait:${w.strategy.id}`)).toMatchObject({ wait: eth?.potWait });
    store().setStrategyEnabled(w.strategy.id, false);
    expect((await lanes())[0]?.potWait?.code).toBe("paused");
  });
});
