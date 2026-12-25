import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listBridgeOps } from "../../src/db/bridge-store.ts";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { groupWaits } from "../../src/engine/lane-waits.ts";
import { LANE_FUNDING_LEAD_MS } from "../../src/engine/lanes.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { depositOf, stable } from "./rig.ts";
import { FakeRelay, ethUsdc, laneWorld, usd, type LaneWorld } from "./funder-rig.ts";

/**
 * When the lane funder moves money owed to a lane: at once for a strategy that spends deposits as they come, for a scheduled
 * strategy shortly before the lane's next scheduled buy, and for a threshold strategy once the lane's pot plus what is owed to it
 * reaches its minimum batch: deposits pile up and travel in one transfer, right before they are needed.
 */

const at = (iso: string) => Date.parse(`${iso}:00.000Z`);
/** The day schedule's next buy of a lane that never bought: 12:00 on the day the strategy was made. */
const NOON = at("2026-12-18T12:00");

let w: LaneWorld;
let relay: FakeRelay;
let clock: { now: number };

const store = () => w.rig.app.store;
const ops = () => listBridgeOps(store());
const owed = () =>
  store()
    .openCredits(w.strategy.id)
    .filter((c) => c.reservedForLane !== null);

const funderOf = (allowLive = true) =>
  new LaneFunder({
    store: store(),
    prices: w.rig.app.prices,
    chains: w.rig.app.chains,
    vault: { unlocked: true },
    bus: w.rig.app.bus,
    config: { allowLive },
    relay,
    scheduler: w.rig.app.scheduler,
    now: () => clock.now,
  });

/** A deposit on the Ethereum wallet: 60% stays, 40% is owed to BNB Smart Chain. */
function deposit(total: number, simulated = false) {
  planDeposit(store(), w.eth, depositOf(w.rig.app, w.eth, ethUsdc(), usd(total), { simulated }));
}

function schedule(s: object) {
  store()
    .db.prepare("UPDATE strategies SET config = json_set(config, '$.schedule', json(?)), created_at = '2026-12-18T00:00:00.000Z' WHERE id = ?")
    .run(JSON.stringify(s), w.strategy.id);
}

/** The lane on BNB Smart Chain bought at `iso` (its batch is what its next run follows). */
function laneBought(iso: string) {
  const basketId = (store().getStrategy(w.strategy.id)!.allocation as { basketId: string }).basketId;
  store().insertBatch({ id: "b-lane", strategyId: w.strategy.id, basketId, totalUsd: 1, plan: { lane: "bsc", legs: [] } });
  store()
    .db.prepare("UPDATE batches SET created_at = ? WHERE id = 'b-lane'")
    .run(new Date(at(iso)).toISOString());
}

beforeEach(async () => {
  w = await laneWorld();
  clock = { now: NOON - 6 * 3_600_000 };
  relay = new FakeRelay();
  relay.now = () => clock.now;
});
afterEach(async () => {
  vi.useRealTimers();
  await w.rig.close();
});

describe("a strategy that spends deposits as they come", () => {
  it("has its money moved as soon as the limit allows, at any hour: it is needed now", async () => {
    deposit(40);
    expect(await funderOf().tick()).toMatchObject([{ outcome: "started" }]);
    expect(ops()).toHaveLength(1);
  });
});

describe("a strategy on an interval", () => {
  beforeEach(() => schedule({ mode: "interval", every: "day", atUtc: "12:00", weekday: 1 }));

  it("keeps what is owed where it landed while the lane's next buy is far, and asks Relay for nothing", async () => {
    deposit(40);
    const [r] = await funderOf().tick();
    expect(r).toMatchObject({ outcome: "waiting" });
    expect(r && "reason" in r && r.reason).toMatch(/next buy/);
    expect(relay.asked).toHaveLength(0);
    expect(ops()).toHaveLength(0);
    expect(owed()).toHaveLength(1);
  });

  it("moves all that piled up in one transfer once the next buy is within the lead time, not a minute sooner", async () => {
    const funder = funderOf();
    deposit(20);
    deposit(20);
    clock.now = NOON - LANE_FUNDING_LEAD_MS - 1_000;
    expect(await funder.tick()).toMatchObject([{ outcome: "waiting" }]);
    deposit(20);
    expect(ops()).toHaveLength(0);
    clock.now = NOON - LANE_FUNDING_LEAD_MS;
    expect(await funder.tick()).toMatchObject([{ outcome: "started", paper: false }]);
    expect(ops().map((o) => o.amount)).toEqual([usd(24).toString()]);
    expect(owed()).toHaveLength(0);
  });

  it("moves at once when the lane's buy is overdue, since the money would be spent the moment it arrives", async () => {
    deposit(40);
    clock.now = NOON + 5 * 60_000;
    expect(await funderOf().tick()).toMatchObject([{ outcome: "started" }]);
  });

  it("follows the lane's own last buy: after it bought, the next interval is the one that counts", async () => {
    laneBought("2026-12-18T12:00");
    clock.now = at("2026-12-18T12:05");
    deposit(40);
    const funder = funderOf();
    expect(await funder.tick()).toMatchObject([{ outcome: "waiting" }]);
    clock.now = at("2026-12-19T11:00");
    expect(await funder.tick()).toMatchObject([{ outcome: "waiting" }]);
    clock.now = at("2026-12-19T11:31");
    expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
  });

  it("is the lane it is owed to that counts, not the lane the money sits on", async () => {
    // The Ethereum lane bought a minute ago; the BNB Smart Chain lane never did and its buy is overdue.
    store().insertBatch({ id: "b-home", strategyId: w.strategy.id, basketId: null, totalUsd: 1, plan: { legs: [] } });
    clock.now = NOON + 60_000;
    deposit(40);
    expect(await funderOf().tick()).toMatchObject([{ outcome: "started" }]);
  });

  it("waits the same way on paper, and makes the paper transfer inside the lead time", async () => {
    // Test money: paper never moves what a real deposit owes (ADR 0005).
    deposit(40, true);
    const paper = funderOf(false);
    expect(await paper.tick()).toMatchObject([{ outcome: "waiting" }]);
    expect(ops()).toHaveLength(0);
    clock.now = NOON - 10 * 60_000;
    expect(await paper.tick()).toMatchObject([{ outcome: "started", paper: true }]);
    expect(ops().map((o) => o.mode)).toEqual(["paper"]);
  });

  it("works on an hourly clock: a transfer in the half hour before each hour", async () => {
    schedule({ mode: "interval", every: "hour", atUtc: "00:00", weekday: 1 });
    laneBought("2026-12-18T10:00");
    deposit(40);
    clock.now = at("2026-12-18T10:20");
    const funder = funderOf();
    expect(await funder.tick()).toMatchObject([{ outcome: "waiting" }]);
    clock.now = at("2026-12-18T10:31");
    expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
  });
});

describe("a strategy that buys once a pot is big enough (threshold)", () => {
  const owedTo = () =>
    store()
      .openCredits(w.strategy.id)
      .filter((c) => c.reservedForLane === "bsc");
  /** Money in the BNB Smart Chain lane's own pot (the stub prices stablecoins at amount / 1e6 on every chain). */
  const potOnBsc = (usdAmount: number, over: { simulated?: boolean } = {}) =>
    store().addCredit({
      strategyId: w.strategy.id,
      walletId: w.bsc.id,
      depositId: null,
      asset: stable("bsc", "USDT"),
      amount: usd(usdAmount).toString(),
      transferredFrom: `t-pot-${usdAmount}-${over.simulated ? "paper" : "live"}`,
      simulated: over.simulated ?? false,
    });
  const minBatch = (scheduleMin: number, strategyMin: number | null = null) => {
    schedule({ mode: "threshold", minBatchUsd: scheduleMin });
    store().db.prepare("UPDATE strategies SET config = json_set(config, '$.minBatchUsd', ?) WHERE id = ?").run(strategyMin, w.strategy.id);
  };

  const owedIn = (coin: "USDC" | "USDT", total: number, simulated = false) =>
    planDeposit(store(), w.eth, depositOf(w.rig.app, w.eth, stable("ethereum", coin), usd(total), { simulated }));
  const waitsOf = async () => {
    const deps = { store: store(), chains: w.rig.app.chains, config: { allowLive: true }, vault: { unlocked: true }, scheduler: w.rig.app.scheduler };
    const waits = await groupWaits(deps, store().getStrategy(w.strategy.id)!, clock.now);
    return waits.map(({ group, note }) => ({ coin: group.asset === ethUsdc() ? "USDC" : "USDT", paper: group.simulated, ...note.wait }));
  };

  it("keeps what is owed where it landed while the lane's pot plus what is owed is below the minimum batch, and asks Relay for nothing", async () => {
    minBatch(50);
    deposit(40); // $16 owed
    const [r] = await funderOf().tick();
    expect(r).toMatchObject({ outcome: "waiting" });
    expect(r && "reason" in r && r.reason).toBe("Moves when the lane's pot reaches $50.00");
    expect(relay.asked).toHaveLength(0);
    expect(ops()).toHaveLength(0);
    expect(owedTo()).toHaveLength(1);
  });

  it("counts the lane's own pot: moves once the pot and what would arrive together reach the minimum batch, not a cent sooner", async () => {
    minBatch(50);
    deposit(40); // $16 owed: at least $15.92 arrives, at the most a move may cost (0.5%)
    potOnBsc(34.07);
    expect(await funderOf().tick()).toMatchObject([{ outcome: "waiting" }]);
    potOnBsc(0.01);
    expect(await funderOf().tick()).toMatchObject([{ outcome: "started", paper: false }]);
    expect(ops().map((o) => o.amount)).toEqual([usd(16).toString()]);
  });

  it("doesn't move a sum that only just reaches the minimum: what arrives would be below it, a paid move that buys nothing", async () => {
    minBatch(16);
    deposit(40); // exactly $16 owed
    const [r] = await funderOf().tick();
    expect(r).toMatchObject({ outcome: "waiting", reason: "Moves when the lane's pot reaches $16.00" });
    expect(relay.asked).toHaveLength(0);
    expect(await waitsOf()).toMatchObject([{ code: "pot", haveUsd: 15.92, needUsd: 16 }]);
    potOnBsc(0.08);
    expect(await funderOf().tick()).toMatchObject([{ outcome: "started" }]);
  });

  it("holds the lane to the larger of the schedule's minimum and the strategy's own", async () => {
    minBatch(14, 50);
    deposit(40);
    expect(await funderOf().tick()).toMatchObject([{ outcome: "waiting" }]);
    minBatch(14, 10);
    expect(await funderOf().tick()).toMatchObject([{ outcome: "started" }]);
  });

  it("adds up everything owed to the lane, from every coin it sits in: they move together", async () => {
    minBatch(30);
    deposit(40);
    planDeposit(store(), w.eth, depositOf(w.rig.app, w.eth, stable("ethereum", "USDT"), usd(50)));
    // $16 in one coin, $20 in the other: alone neither reaches $30, together they do.
    const results = await funderOf().tick();
    expect(results).toMatchObject([{ outcome: "started" }, { outcome: "started" }]);
    expect(ops()).toHaveLength(2);
  });

  it("is not sent a part it can't spend: a coin too small to move justifies no move of the other", async () => {
    minBatch(25);
    // $14 in USDC could move (from $13.20 at the 0.5% limit), $12 in USDT could not (from $16.07): the lane would get $14 of the $25 it buys from.
    owedIn("USDC", 35);
    owedIn("USDT", 30);
    const funder = funderOf();
    expect(await funder.tick()).toMatchObject([
      { outcome: "waiting", reason: "Moves when the lane's pot reaches $25.00" },
      { outcome: "waiting", reason: expect.stringMatching(/^Waits until \$16\.07: moving \$12\.00 costs/) },
    ]);
    expect(relay.asked).toHaveLength(0);
    expect(ops()).toHaveLength(0);
    expect(await waitsOf()).toMatchObject([
      { coin: "USDC", code: "pot", haveUsd: 13.93, needUsd: 25 },
      { coin: "USDT", code: "size", haveUsd: 12, needUsd: 16.07 },
    ]);
    // The next deposit makes the second coin large enough: everything that justified the move travels.
    owedIn("USDT", 11);
    expect(await funder.tick()).toMatchObject([{ outcome: "started" }, { outcome: "started" }]);
    expect(ops().map((o) => Number(o.amount) / 1e6)).toEqual([14, 16.4]);
  });

  it("moves the coin that is enough by itself, and leaves the one too small to move where it is", async () => {
    minBatch(25);
    owedIn("USDC", 70); // $28 owed
    owedIn("USDT", 30); // $12 owed
    expect(await funderOf().tick()).toMatchObject([{ outcome: "started" }, { outcome: "waiting", reason: expect.stringMatching(/^Waits until \$16\.07/) }]);
    expect(ops().map((o) => Number(o.amount) / 1e6)).toEqual([28]);
  });

  it("counts the pot with what can move: a part that fills the pot goes without the rest", async () => {
    minBatch(25);
    potOnBsc(11.1);
    owedIn("USDC", 35);
    owedIn("USDT", 30);
    expect(await funderOf().tick()).toMatchObject([{ outcome: "started" }, { outcome: "waiting" }]);
  });

  it("judges real and test money apart when it asks what can move", async () => {
    minBatch(25);
    // Real: $14 that could move and $12 that could not. Test money: $14 and $20, both large enough.
    owedIn("USDC", 35);
    owedIn("USDT", 30);
    owedIn("USDC", 35, true);
    owedIn("USDT", 50, true);
    expect(await waitsOf()).toMatchObject([
      { coin: "USDC", paper: false, code: "pot", haveUsd: 13.93 },
      { coin: "USDT", paper: false, code: "size" },
      { coin: "USDC", paper: true, code: "ready" },
      { coin: "USDT", paper: true, code: "ready" },
    ]);
    const results = await funderOf().tick();
    expect(results.map((r) => r.outcome)).toEqual(["waiting", "waiting", "started", "started"]);
    expect(ops().map((o) => o.mode)).toEqual(["paper", "paper"]);
  });

  it("keeps real money and paper apart: test money's debt doesn't count the real pot", async () => {
    minBatch(50);
    potOnBsc(34);
    planDeposit(store(), w.eth, depositOf(w.rig.app, w.eth, ethUsdc(), usd(40), { simulated: true }));
    const [r] = await funderOf().tick();
    expect(r).toMatchObject({ outcome: "waiting" });
    expect(r && "reason" in r && r.reason).toBe("Moves when the lane's pot reaches $50.00");
    potOnBsc(34.1, { simulated: true });
    expect(await funderOf().tick()).toMatchObject([{ outcome: "started", paper: true }]);
  });

  it("still holds to the smallest transfer the fee limit allows once the pot is there", async () => {
    minBatch(50);
    deposit(10); // $4 owed, far below what moves within the limit
    potOnBsc(46.1);
    const [r] = await funderOf().tick();
    expect(r).toMatchObject({ outcome: "waiting" });
    expect(r && "reason" in r && r.reason).toMatch(/Waits until \$/);
    expect(relay.asked).toHaveLength(0);
  });
});

describe("what the strategy's state says of money owed to a lane", () => {
  it("says a threshold lane gets its money when its pot reaches the minimum batch, and after that that it moves in the next round", async () => {
    schedule({ mode: "threshold", minBatchUsd: 50 });
    deposit(40);
    const reason = async () => {
      const res = await w.rig.call<{ state: { lanes: { chain: string; owed: { reason: string }[] }[] } }>("GET", `/api/strategies/${w.strategy.id}`);
      return res.body.state.lanes.find((l) => l.chain === "bsc")?.owed[0]?.reason;
    };
    expect(await reason()).toBe("Moves when the lane's pot reaches $50.00");
    store().addCredit({
      strategyId: w.strategy.id,
      walletId: w.bsc.id,
      depositId: null,
      asset: stable("bsc", "USDT"),
      amount: usd(34.1).toString(),
      transferredFrom: "t-pot",
    });
    expect(await reason()).toBe("Moves in the next round of transfers");
  });

  it("says it moves shortly before the lane's next buy, and after that that it moves in the next round", async () => {
    schedule({ mode: "interval", every: "day", atUtc: "12:00", weekday: 1 });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOON - 6 * 3_600_000);
    deposit(40);
    const reasonNow = async () => {
      const res = await w.rig.call<{ state: { lanes: { chain: string; owed: { reason: string }[] }[] } }>("GET", `/api/strategies/${w.strategy.id}`);
      return res.body.state.lanes.find((l) => l.chain === "bsc")?.owed[0]?.reason;
    };
    expect(await reasonNow()).toBe("Moves shortly before the lane's next buy, 2026-12-18 12:00 UTC");
    vi.setSystemTime(NOON - 10 * 60_000);
    expect(await reasonNow()).toBe("Moves in the next round of transfers");
  });
});
