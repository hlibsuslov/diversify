import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listBridgeOps } from "../../src/db/bridge-store.ts";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { archiveStrategy, closeStrategy, finishClosing, lifecycleOf } from "../../src/engine/lifecycle.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { FakeRelay, ethUsdc, laneWorld, usd, type LaneWorld } from "./funder-rig.ts";
import { depositOf } from "./rig.ts";

let w: LaneWorld;
let relay: FakeRelay;
let funder: LaneFunder;

const store = () => w.rig.app.store;
const strategy = () => store().getStrategy(w.strategy.id)!;
const ops = () => listBridgeOps(store());
const setState = (state: string) => store().db.prepare("UPDATE bridge_ops SET state = ?").run(state);

async function started() {
  planDeposit(store(), w.eth, depositOf(w.rig.app, w.eth, ethUsdc(), usd(40)));
  const [r] = await funder.tick();
  if (r?.outcome !== "started") throw new Error(`not started: ${JSON.stringify(r)}`);
  return ops()[0]!;
}

beforeEach(async () => {
  w = await laneWorld();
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
});
afterEach(() => w.rig.close());

describe("the funder and a strategy that is not active", () => {
  it("starts nothing for a strategy that was paused while the quote was read, and leaves its credits open", async () => {
    planDeposit(store(), w.eth, depositOf(w.rig.app, w.eth, ethUsdc(), usd(40)));
    relay.during = () => void store().db.prepare("UPDATE strategies SET enabled = 0 WHERE id = ?").run(w.strategy.id);
    const [r] = await funder.tick();
    expect(r).toMatchObject({ outcome: "waiting", reason: expect.stringMatching(/not active/) });
    expect(ops()).toHaveLength(0);
    expect(
      store()
        .openCredits(w.strategy.id)
        .some((c) => c.reservedForLane === "bsc"),
    ).toBe(true);
  });

  it("starts nothing for a paused, closing or archived strategy at all", async () => {
    planDeposit(store(), w.eth, depositOf(w.rig.app, w.eth, ethUsdc(), usd(40)));
    store().db.prepare("UPDATE strategies SET enabled = 0 WHERE id = ?").run(w.strategy.id);
    expect(await funder.tick()).toEqual([]);
    store().setStrategyLifecycle(w.strategy.id, "closing");
    expect(await funder.tick()).toEqual([]);
    expect(relay.asked).toHaveLength(0);
  });
});

describe("closing a strategy with a lane transfer", () => {
  it("cancels one that has signed nothing: its credits go back to the pot and are released with it", async () => {
    const op = await started();
    closeStrategy(store(), strategy(), { action: "release" });
    const after = ops().find((o) => o.id === op.id)!;
    expect(after.state).toBe("FAILED");
    expect(after.error).toMatch(/strategy was closed.*nothing was sent/i);
    // The credits that were consumed for it came back and were released with the rest of the pot.
    expect(store().openCredits(w.strategy.id)).toEqual([]);
    expect(store().db.prepare("SELECT COUNT(*) n FROM credits WHERE batch_id = ?").get(`lane:${op.id}`)).toEqual({ n: 0 });
  });

  it("waits for one that is on its way: settlement pending, not archived, until it has landed", async () => {
    const op = await started();
    setState("BRIDGE_PENDING");
    store()
      .db.prepare(
        'UPDATE bridge_ops SET source_txs = \'[{"label":"deposit","state":"confirmed","signed":{"hash":"0x1","raw":"","validity":{}}}]\' WHERE id = ?',
      )
      .run(op.id);
    closeStrategy(store(), strategy(), { action: "release" });
    expect(ops()[0]!.state).toBe("BRIDGE_PENDING");
    expect(lifecycleOf(store(), strategy())).toBe("settlement_pending");
    expect(finishClosing(store())).toEqual([]);
    expect(strategy().lifecycle).toBe("closing");
    // It lands: the strategy is archived on the next round (its arrival credit is released like the rest of its pot).
    setState("DELIVERED");
    expect(finishClosing(store())).toEqual([w.strategy.name]);
    expect(strategy().lifecycle).toBe("archived");
  });

  it("waits for one that asked for the owner, too", async () => {
    await started();
    setState("RECOVERY_REQUIRED");
    closeStrategy(store(), strategy(), { action: "release" });
    expect(lifecycleOf(store(), strategy())).toBe("settlement_pending");
    expect(finishClosing(store())).toEqual([]);
  });

  it("is not archived by hand while a transfer is open", async () => {
    await started();
    setState("BRIDGE_PENDING");
    store().db.prepare("UPDATE strategies SET enabled = 0 WHERE id = ?").run(w.strategy.id);
    store().consumeCredits(
      store()
        .openCredits(w.strategy.id)
        .map((c) => c.id),
      "released",
    );
    expect(() => archiveStrategy(store(), strategy())).toThrow(/transfer/);
    setState("DELIVERED");
    archiveStrategy(store(), strategy());
    expect(strategy().lifecycle).toBe("archived");
  });
});
