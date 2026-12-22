import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listBridgeOps } from "../../src/db/bridge-store.ts";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { depositOf, stable } from "./rig.ts";
import { BSC_TOKEN, ETH_TOKEN, FakeRelay, ethUsdc, laneWorld, usd, type LaneWorld } from "./funder-rig.ts";

/** minDepositUsd on a strategy with lanes: a deposit below it is set aside whole, whichever of its parts is seen first. */

const MIN = 100;

let w: LaneWorld;
let relay: FakeRelay;
let funder: LaneFunder;

const store = () => w.rig.app.store;
const open = () => store().openCredits(w.strategy.id);
const ignored = () => store().db.prepare("SELECT id, deposit_id FROM credits WHERE batch_id LIKE 'ignored:%'").all() as { id: string; deposit_id: string }[];
const ops = () => listBridgeOps(store());
const dustLines = () => store().db.prepare("SELECT message FROM events WHERE type = 'scheduler.dust'").all() as { message: string }[];
const row = () => store().getStrategy(w.strategy.id)!;

async function boot(items?: Parameters<typeof laneWorld>[0]) {
  w = await laneWorld(items);
  store().db.prepare("UPDATE strategies SET config = json_set(config, '$.minDepositUsd', ?) WHERE id = ?").run(MIN, w.strategy.id);
  relay = new FakeRelay();
  funder = new LaneFunder({
    store: store(),
    prices: w.rig.app.prices,
    chains: w.rig.app.chains,
    scheduler: w.rig.app.scheduler,
    vault: { unlocked: true },
    bus: w.rig.app.bus,
    config: { allowLive: true },
    relay,
  });
}
const deposit = (amount: number, opts: { usdValue?: number } = {}) => {
  const d = depositOf(w.rig.app, w.eth, ethUsdc(), usd(amount), opts.usdValue === undefined ? {} : { usdValue: opts.usdValue });
  planDeposit(store(), w.eth, d);
  return d;
};

beforeEach(() => boot());
afterEach(() => w.rig.close());

describe("a deposit below minDepositUsd, on a strategy with lanes", () => {
  it("is set aside whole when the lane it landed on sees its own part first: nothing is bought, nothing is left owed to move", async () => {
    const d = deposit(40);
    expect(open()).toHaveLength(2);
    expect(await w.rig.app.scheduler.run(row(), "owner")).toEqual([]);
    expect(open()).toEqual([]);
    expect(ignored().map((c) => c.deposit_id)).toEqual([d.id, d.id]);
    expect(dustLines()).toHaveLength(1);
    // The funder has nothing to move, whatever its switches say.
    expect(await funder.tick()).toEqual([]);
    expect(relay.asked).toHaveLength(0);
    expect(ops()).toHaveLength(0);
  });

  it("is set aside whole when the lane funder sees the part owed to another lane first: Relay is not asked and nothing moves", async () => {
    const d = deposit(40);
    expect(await funder.tick()).toEqual([]);
    expect(relay.asked).toHaveLength(0);
    expect(ops()).toHaveLength(0);
    expect(open()).toEqual([]);
    expect(ignored().map((c) => c.deposit_id)).toEqual([d.id, d.id]);
    expect(dustLines()).toHaveLength(1);
    // The lane it landed on finds nothing to spend.
    expect(await w.rig.app.scheduler.run(row(), "owner")).toEqual([]);
  });

  it("is set aside by the funder on paper too", async () => {
    deposit(40);
    const offline = new LaneFunder({
      store: store(),
      prices: w.rig.app.prices,
      chains: w.rig.app.chains,
      scheduler: w.rig.app.scheduler,
      vault: { unlocked: true },
      bus: w.rig.app.bus,
      config: { allowLive: false },
      relay,
    });
    expect(await offline.tick()).toEqual([]);
    expect(ops()).toHaveLength(0);
    expect(open()).toEqual([]);
  });

  it("takes the stablecoin share with it", async () => {
    await w.rig.close();
    await boot([
      { token: ETH_TOKEN, weightBps: 4_000 },
      { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
      { token: "cash", weightBps: 2_000 },
    ]);
    deposit(40);
    expect(open()).toHaveLength(3);
    await w.rig.app.scheduler.run(row(), "owner");
    expect(open()).toEqual([]);
    expect(ignored()).toHaveLength(3);
    expect(store().cashHeldUsd(w.strategy.id)).toBe(0);
    expect(dustLines()).toHaveLength(1);
  });

  it("is valued at what the monitor stored when it did, else at the coin's price", async () => {
    deposit(40, { usdValue: 140 });
    // Worth $140 on the books: not dust, whatever the coins say.
    expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
    expect(ignored()).toEqual([]);
  });

  it("is dust only below the minimum: a deposit of exactly the minimum is spent and moved as always", async () => {
    deposit(MIN);
    expect(await w.rig.app.scheduler.run(row(), "owner")).toHaveLength(1);
    expect(ignored()).toEqual([]);
    expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
  });

  it("is left out of what the funder moves: only the deposits above the minimum are carried", async () => {
    const big = deposit(200);
    const small = deposit(40);
    const [r] = await funder.tick();
    expect(r).toMatchObject({ outcome: "started" });
    expect(ops().map((o) => o.amount)).toEqual([usd(80).toString()]);
    expect(ignored().map((c) => c.deposit_id)).toEqual([small.id, small.id]);
    expect(ignored().some((c) => c.deposit_id === big.id)).toBe(false);
  });

  it("is never set aside on a strategy with no minimum", async () => {
    store().db.prepare("UPDATE strategies SET config = json_set(config, '$.minDepositUsd', NULL) WHERE id = ?").run(w.strategy.id);
    deposit(1);
    await w.rig.app.scheduler.run(row(), "owner");
    expect(ignored()).toEqual([]);
  });

  it("is checked on deposits of any coin the lane takes", async () => {
    const d = depositOf(w.rig.app, w.bsc, stable("bsc", "USDT"), 40n * 10n ** 18n);
    planDeposit(store(), w.bsc, d);
    // BNB Smart Chain's stablecoins have 18 decimals: priced as such (the rig's default price reads every stablecoin as six).
    vi.spyOn(w.rig.app.prices, "valueUsd").mockImplementation(async (chain, _asset, amount) => Number(amount) / 10 ** (chain === "bsc" ? 18 : 6));
    expect(await funder.tick()).toEqual([]);
    expect(ignored().map((c) => c.deposit_id)).toEqual([d.id, d.id]);
  });

  it("is valued the same way by the funder and the lane: a deposit with no stored value is priced, not read at face value", async () => {
    // A stablecoin a little under its peg: $100 at face value, $99.95 at the price both loops must agree on.
    vi.spyOn(w.rig.app.prices, "valueUsd").mockImplementation(async (_chain, _asset, amount) => (Number(amount) / 1e6) * 0.9995);
    const d = deposit(MIN);
    expect(await funder.tick()).toEqual([]);
    expect(relay.asked).toHaveLength(0);
    expect(ops()).toHaveLength(0);
    expect(ignored().map((c) => c.deposit_id)).toEqual([d.id, d.id]);
  });
});
