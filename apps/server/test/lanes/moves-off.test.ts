import { afterEach, describe, expect, it } from "vitest";
import type { Strategy } from "@diversify/shared";
import { getBridgeOp, insertBridgeOp, listBridgeOps, transitionBridgeOp, type BridgeTxRecord } from "../../src/db/bridge-store.ts";
import { closeDb, openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";
import { HELD_NOTE, releaseHeldDeposits } from "../../src/engine/lane-holds.ts";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { FakeRelay, laneWorld, ethUsdc, usd, type LaneWorld } from "./funder-rig.ts";
import { booksOf, creditLines, creditTotals, directWorld, reservedElsewhere, solToken, bnbToken, units, type DirectWorld } from "./direct-rig.ts";
import { depositOf, makeBasket, stable, strategyBody } from "./rig.ts";
import { PASSWORD } from "../vault/helpers.ts";
import { planDeposit } from "../../src/engine/planner.ts";

// "Moves between chains" off (ADR 0011): a deposit belongs to the lane it lands on, and nothing is set aside for another.

let w: DirectWorld;
let lw: LaneWorld | null = null;
afterEach(async () => {
  await (lw ?? w).rig.close();
  lw = null;
});

const store = () => w.rig.app.store;
const flip = (on: boolean) => w.rig.call<Strategy>("PATCH", `/api/strategies/${w.strategy.id}/lane-transfers`, { on });
const makeFunder = (world: { rig: DirectWorld["rig"] }, relay = new FakeRelay()) =>
  new LaneFunder({
    store: world.rig.app.store,
    prices: world.rig.app.prices,
    chains: world.rig.app.chains,
    scheduler: world.rig.app.scheduler,
    vault: { unlocked: true },
    bus: world.rig.app.bus,
    config: { allowLive: true },
    relay,
  });

describe("a deposit while moves between chains are off", () => {
  it("belongs whole to the lane it lands on, on either chain", async () => {
    w = await directWorld({ on: false });
    w.deposit("sol", 5);
    w.deposit("bnb", 3);
    expect(creditLines(w)).toEqual([
      ["solana", "5000000", null],
      ["bsc", units("bsc", 3).toString(), null],
    ]);
    expect(store().spendableCredits(w.strategy.id, w.bnb.id)).toHaveLength(1);
    expect((await booksOf(w)).balanced).toBe(true);
  });

  it("keeps the basket's stablecoin share, to the unit", async () => {
    w = await directWorld({ solBps: 5_000, bnbBps: 3_333, cashBps: 1_667, on: false });
    w.deposit("sol", 3.000001);
    expect(creditLines(w)).toEqual([
      ["solana", (3_000_001n - 500_100n).toString(), null],
      ["solana", "500100", "cash"],
    ]);
  });

  it("stays free money on a lane whose chain has no token of the basket, and the lane says so", async () => {
    w = await directWorld({ solBps: 0, bnbBps: 10_000, on: false });
    w.deposit("sol", 5);
    expect(creditLines(w)).toEqual([["solana", "5000000", null]]);
    await w.rig.app.scheduler.run(store().getStrategy(w.strategy.id)!, false);
    expect(creditLines(w)).toHaveLength(1);
    expect(w.rig.app.scheduler.state(store().getStrategy(w.strategy.id)!).waitingReason).toMatch(/no tokens on Solana/);
  });
});

describe("where the switch starts for a new strategy", () => {
  const create = async (over: Record<string, unknown>, key?: string) => {
    const { laneTransfers: _on, ...body } = strategyBody(w.spare.pop()!, (w.strategy.allocation as { basketId: string }).basketId, {
      name: "New",
      percentBps: 1,
      enabled: false,
    });
    return w.rig.call<Strategy>("POST", "/api/strategies", { ...body, ...over }, key);
  };

  it("off unless the owner asks for it on, never inside the settings, and an edit leaves it as it is", async () => {
    w = await directWorld();
    const plain = await create({});
    expect(plain.body.laneTransfers).toBe(false);
    const on = await create({ laneTransfers: true });
    expect(on.body.laneTransfers).toBe(true);
    const config = store().db.prepare("SELECT config FROM strategies WHERE id = ?").get(on.body.id) as { config: string };
    expect(config.config).not.toContain("laneTransfers");
    const edited = await w.rig.call<Strategy>("PUT", `/api/strategies/${on.body.id}`, { ...on.body, name: "Edited", laneTransfers: false });
    expect([edited.status, edited.body.name, edited.body.laneTransfers]).toEqual([200, "Edited", true]);
  });

  it("an API key of any scope creates it off and is refused when it asks for on", async () => {
    w = await directWorld();
    const key = (await w.rig.call<{ secret: string }>("POST", "/api/api-keys", { name: "full", scope: "full", password: PASSWORD })).body.secret;
    expect((await create({}, key)).body.laneTransfers).toBe(false);
    expect(await create({ laneTransfers: true }, key)).toMatchObject({ status: 403 });
  });
});

describe("an edit that takes a strategy to a second chain", () => {
  type Edited = Strategy & { movesTurnedOff?: { strategyId: string; name: string }[] };
  const SOL = () => ({ token: solToken(0), weightBps: 10_000 });
  const TWO = () => [
    { token: solToken(0), weightBps: 5_000 },
    { token: bnbToken(0), weightBps: 5_000, chain: "bsc" as const },
  ];
  const isOn = (id: string) => store().getStrategy(id)!.laneTransfers;
  const events = () => store().listEvents({ type: "strategy.lane_transfers", limit: 10 });
  const editBasket = (id: string, items: unknown[], key?: string) => w.rig.call<Edited>("PUT", `/api/baskets/${id}`, { ...store().getBasket(id)!, items }, key);
  /** A strategy on Solana alone with its stored "on", as every strategy had before the switch meant anything. */
  async function single(over: Record<string, unknown> = {}) {
    w = await directWorld();
    const basket = await makeBasket(w.rig, "solana", [SOL()]);
    const body = strategyBody(w.spare.pop()!, basket.id, { name: "Single", ...over });
    const s = (await w.rig.call<Strategy>("POST", "/api/strategies", body)).body;
    store().setLaneTransfers(s.id, true);
    return { basket, s };
  }

  it("turns its moves off, says so in the answer and the log, and the owner can turn them on", async () => {
    const { basket, s } = await single();
    const r = await editBasket(basket.id, TWO());
    expect(r).toMatchObject({ status: 200, body: { movesTurnedOff: [{ strategyId: s.id, name: "Single" }] } });
    expect(isOn(s.id)).toBe(false);
    expect(events()).toHaveLength(1);
    await w.rig.call("PATCH", `/api/strategies/${s.id}/lane-transfers`, { on: true });
    // On several chains already: an edit keeps the owner's choice and says nothing.
    const again = await editBasket(basket.id, [...TWO().slice(0, 1), { ...TWO()[1], weightBps: 4_000 }, { token: "cash", weightBps: 1_000 }]);
    expect(again.status).toBe(200);
    expect(again.body.movesTurnedOff).toBeUndefined();
    expect(isOn(s.id)).toBe(true);
    // The chain removed and added again is a second chain again.
    await editBasket(basket.id, [SOL()]);
    expect(isOn(s.id)).toBe(true);
    await editBasket(basket.id, TWO());
    expect(isOn(s.id)).toBe(false);
  });

  it("an API key's edit does the same, and a strategy that was off is not named", async () => {
    const { basket, s } = await single({ enabled: false });
    const key = (await w.rig.call<{ secret: string }>("POST", "/api/api-keys", { name: "full", scope: "full", password: PASSWORD })).body.secret;
    expect((await editBasket(basket.id, TWO(), key)).body.movesTurnedOff).toHaveLength(1);
    expect(isOn(s.id)).toBe(false);
    await editBasket(basket.id, [SOL()]);
    expect((await editBasket(basket.id, TWO())).body.movesTurnedOff).toBeUndefined();
  });

  it("another basket for the strategy counts too, and so does any basket of a rotation, whichever is current", async () => {
    const { s } = await single();
    const two = await makeBasket(w.rig, "solana", TWO());
    const put = (allocation: unknown) =>
      w.rig.call<Edited>("PUT", `/api/strategies/${s.id}`, { ...strategyBody(s.walletId, two.id, { name: "Single" }), allocation });
    const r = await put({ mode: "basket", basketId: two.id });
    expect(r).toMatchObject({ status: 200, body: { laneTransfers: false, movesTurnedOff: [{ strategyId: s.id }] } });

    const one = await makeBasket(w.rig, "solana", [SOL()]);
    const other = await makeBasket(w.rig, "solana", [SOL()]);
    expect(await put({ mode: "rotation", period: "week", basketIds: [one.id, other.id], anchor: "2026-12-07T00:00:00.000Z" })).toMatchObject({ status: 200 });
    await w.rig.call("PATCH", `/api/strategies/${s.id}/lane-transfers`, { on: true });
    expect((await editBasket(other.id, TWO())).body.movesTurnedOff).toMatchObject([{ strategyId: s.id }]);
    await w.rig.call("PATCH", `/api/strategies/${s.id}/lane-transfers`, { on: true });
    expect((await editBasket(one.id, TWO())).body.movesTurnedOff).toBeUndefined();
    expect(isOn(s.id)).toBe(true);
  });

  it("a deposit that follows belongs whole to the lane it lands on; an archived strategy is left as it was", async () => {
    const { basket, s } = await single();
    const closed = (await w.rig.call<Strategy>("POST", "/api/strategies", strategyBody(w.spare.pop()!, basket.id, { name: "Old" }))).body;
    store().setLaneTransfers(closed.id, true);
    store().db.prepare("UPDATE strategies SET lifecycle = 'archived' WHERE id = ?").run(closed.id);
    expect((await editBasket(basket.id, TWO())).body.movesTurnedOff).toMatchObject([{ strategyId: s.id }]);
    expect(isOn(closed.id)).toBe(true);
    const wallet = store().getWallet(s.walletId)!;
    planDeposit(store(), wallet, depositOf(w.rig.app, wallet, stable("solana", "USDT"), units("solana", 5)));
    expect(store().openCredits(s.id)).toMatchObject([{ amount: "5000000", reservedForLane: null }]);
  });
});

describe("turning moves between chains off", () => {
  it("gives what is owed back to the lane it sits on, creates and loses nothing, and turning it on again leaves it there", async () => {
    w = await directWorld();
    w.deposit("sol", 5);
    w.deposit("bnb", 5);
    expect(reservedElsewhere(w)).toHaveLength(2);
    const before = creditTotals(w);
    expect((await flip(false)).body.laneTransfers).toBe(false);
    expect(reservedElsewhere(w)).toEqual([]);
    expect(creditLines(w).map((c) => c[2])).toEqual([null, "released:bsc", null, "released:solana"]);
    expect(creditTotals(w)).toEqual(before);
    expect((await booksOf(w)).balanced).toBe(true);
    await flip(true);
    await makeFunder(w).tick();
    expect(reservedElsewhere(w)).toEqual([]);
    w.deposit("sol", 5);
    expect(reservedElsewhere(w).map((c) => c.amount)).toEqual(["1500000"]);
  });

  it("never touches the credits of a transfer that has started, and what comes back from it is free", async () => {
    w = await directWorld();
    w.deposit("sol", 50);
    const [c] = reservedElsewhere(w);
    const op = startedOp(c!.id, c!.amount);
    await flip(false);
    const taken = () => store().db.prepare("SELECT batch_id, reserved_for_lane FROM credits WHERE id = ?").get(c!.id);
    expect(taken()).toEqual({ batch_id: `lane:${op}`, reserved_for_lane: "bsc" });
    expect(getBridgeOp(store(), op)!.state).toBe("APPROVED");
    // It ends with nothing sent: free in the same write, not owed again.
    transitionBridgeOp(store(), op, ["APPROVED"], { state: "FAILED", error: "Not started in time; nothing was sent" });
    expect(taken()).toEqual({ batch_id: null, reserved_for_lane: "released:bsc" });
    expect((await booksOf(w)).balanced).toBe(true);
  });

  it("plans a deposit held for an open transfer by the switch as it is when the transfer ends", async () => {
    w = await directWorld();
    w.deposit("sol", 50);
    const [c] = reservedElsewhere(w);
    const op = startedOp(c!.id, c!.amount, true);
    const held = depositOf(w.rig.app, w.sol, stable("solana", "USDT"), units("solana", 5), { status: "pending", note: HELD_NOTE });
    await flip(false);
    expect(releaseHeldDeposits(store())).toBe(0);
    expect(store().hasDepositCredit(held.id, w.strategy.id)).toBe(false);
    const sourceTxs = getBridgeOp(store(), op)!.sourceTxs.map((t) => ({ ...t, state: "expired" as const }));
    transitionBridgeOp(store(), op, ["SOURCE_SUBMITTED"], { state: "FAILED", sourceTxs, error: "The deposit never landed" });
    expect(releaseHeldDeposits(store())).toBe(1);
    expect(store().depositCredits(held.id)).toEqual([expect.objectContaining({ amount: "5000000", reservedForLane: null })]);
    expect(reservedElsewhere(w)).toEqual([]);
  });

  it("ends a proposal that waits for the owner: nothing was sent, its money is free", async () => {
    lw = await laneWorld();
    const s = lw.rig.app.store;
    s.db.prepare("DELETE FROM lane_approvals").run();
    planDeposit(s, lw.eth, depositOf(lw.rig.app, lw.eth, ethUsdc(), usd(40)));
    expect(await makeFunder(lw).tick()).toMatchObject([{ outcome: "proposed" }]);
    await lw.rig.call("PATCH", `/api/strategies/${lw.strategy.id}/lane-transfers`, { on: false });
    expect(listBridgeOps(s)).toMatchObject([{ state: "FAILED", sourceTxs: [], error: expect.stringMatching(/turned off/) }]);
    expect(s.spendableCredits(lw.strategy.id, lw.eth.id).map((c) => c.amount)).toEqual(["24000000", "16000000"]);
  });
});

describe("a strategy that was off with stranded money before this version", () => {
  it("has it freed on the funder's first tick, once, whether it is on or paused, and a strategy with moves on is left alone", async () => {
    w = await directWorld();
    w.deposit("sol", 5);
    // As the older version left it: the switch off, the money still owed.
    store().setLaneTransfers(w.strategy.id, false);
    store().setStrategyEnabled(w.strategy.id, false);
    store().updateSettings({ killSwitch: true });
    const before = creditTotals(w);
    await makeFunder(w).tick();
    const after = creditLines(w);
    expect(after.map((c) => c[2])).toEqual([null, "released:bsc"]);
    await makeFunder(w).tick();
    expect(creditLines(w)).toEqual(after);
    expect(creditTotals(w)).toEqual(before);

    store().setLaneTransfers(w.strategy.id, true);
    store().setStrategyEnabled(w.strategy.id, true);
    w.deposit("sol", 5);
    await makeFunder(w).tick();
    expect(reservedElsewhere(w)).toHaveLength(1);
  });

  it("has a proposal it kept ended on the funder's first tick: nobody can approve it, and it holds the money", async () => {
    lw = await laneWorld();
    const s = lw.rig.app.store;
    s.db.prepare("DELETE FROM lane_approvals").run();
    planDeposit(s, lw.eth, depositOf(lw.rig.app, lw.eth, ethUsdc(), usd(40)));
    const funder = makeFunder(lw);
    expect(await funder.tick()).toMatchObject([{ outcome: "proposed" }]);
    s.setLaneTransfers(lw.strategy.id, false);
    await funder.tick();
    expect(listBridgeOps(s)).toMatchObject([{ state: "FAILED", sourceTxs: [] }]);
    expect(s.spendableCredits(lw.strategy.id, lw.eth.id).reduce((n, c) => n + BigInt(c.amount), 0n)).toBe(usd(40));
  });

  it("changes nothing of a strategy on one chain, its settings byte for byte, in a database of the version before", async () => {
    w = await directWorld();
    const { app } = w.rig;
    // Two active strategies on one chain, as the owner runs them, saved by the version before (the switch column says on).
    const row = store().db.prepare("SELECT config FROM strategies WHERE id = ?").get(w.strategy.id) as { config: string };
    for (const [id, chain, wallet, token] of [
      ["one-sol", "solana", w.sol.id, solToken(0)],
      ["one-bnb", "bsc", w.bnb.id, bnbToken(0)],
    ] as const) {
      const basket = await makeBasket(w.rig, chain, [{ token, weightBps: 10_000 }], id);
      const config = JSON.stringify({ ...JSON.parse(row.config), allocation: { mode: "basket", basketId: basket.id } });
      store()
        .db.prepare(
          "INSERT INTO strategies (id, wallet_id, chain, name, enabled, config, created_at, updated_at, lane_transfers) VALUES (?, ?, ?, ?, 1, ?, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 1)",
        )
        .run(id, wallet, chain, id, config);
      depositOf(app, { id: wallet, chain }, stable(chain, "USDT"), units(chain, 5));
      store().addCredit({ strategyId: id, walletId: wallet, depositId: null, asset: stable(chain, "USDT"), amount: units(chain, 5).toString() });
    }
    const dump = (s: Store) =>
      JSON.stringify({
        strategies: s.db.prepare("SELECT * FROM strategies ORDER BY id").all(),
        lanes: s.db.prepare("SELECT * FROM strategy_lanes ORDER BY strategy_id, chain").all(),
        baskets: s.db.prepare("SELECT * FROM baskets ORDER BY id").all(),
        settings: s.db.prepare("SELECT value FROM settings WHERE key = 'settings'").all(),
        credits: s.db.prepare("SELECT * FROM credits ORDER BY id").all(),
      });
    const before = dump(store());
    const path = `${w.rig.dir}/before.sqlite`;
    store().db.exec(`VACUUM INTO '${path.replaceAll("\\", "/")}'`);
    const db = openDb(path);
    const upgraded = new Store(db);
    await new LaneFunder({
      store: upgraded,
      prices: app.prices,
      chains: app.chains,
      scheduler: app.scheduler,
      vault: { unlocked: true },
      bus: app.bus,
      config: { allowLive: true },
      relay: new FakeRelay(),
    }).tick();
    expect(dump(upgraded)).toBe(before);
    closeDb(db);
  });
});

/** A live lane transfer the credit went into; `signed`: its money transaction is stored, so it may still pay. */
function startedOp(creditId: string, amount: string, signed = false): string {
  const op = insertBridgeOp(store(), {
    kind: "lane",
    strategyId: w.strategy.id,
    provider: "relay",
    usdValue: 15,
    adapter: "relay",
    sourceChain: "solana",
    destChain: "bsc",
    sourceWalletId: w.sol.id,
    destWalletId: w.bnb.id,
    recipient: w.bnb.address,
    sourceAsset: stable("solana", "USDT"),
    destAsset: stable("bsc", "USDT"),
    amount,
    plan: {} as never,
    createdBy: "policy",
  });
  store().consumeCredits([creditId], `lane:${op.id}`);
  transitionBridgeOp(store(), op.id, ["PLANNED"], { state: "APPROVED" });
  if (signed) {
    const tx = { label: "deposit", signed: { hash: "h" }, state: "submitted" } as unknown as BridgeTxRecord;
    transitionBridgeOp(store(), op.id, ["APPROVED"], { state: "SOURCE_SUBMITTED", sourceTxs: [tx] });
  }
  return op.id;
}
