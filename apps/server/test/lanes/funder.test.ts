import { DEFAULT_CROSS_CHAIN } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listBridgeOps } from "../../src/db/bridge-store.ts";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { depositOf, stable } from "./rig.ts";
import { FakeRelay, ethUsdc, laneWorld, usd, type LaneWorld } from "./funder-rig.ts";

const T0 = Date.parse("2026-12-18T12:00:00.000Z");

let w: LaneWorld;
let relay: FakeRelay;
let clock: { now: number };
let funder: LaneFunder;
let vault: { unlocked: boolean };

const store = () => w.rig.app.store;
const cc = (over: Record<string, unknown>) => store().updateSettings({ crossChain: { ...store().getSettings().crossChain, ...over } });

/** A deposit on the Ethereum wallet: 60% stays, 40% is owed to BNB Smart Chain. */
function deposit(total: number, opts: { simulated?: boolean; asset?: string } = {}) {
  const d = depositOf(w.rig.app, w.eth, opts.asset ?? ethUsdc(), usd(total), { simulated: opts.simulated ?? false });
  planDeposit(store(), w.eth, d);
  return d;
}
const owed = () =>
  store()
    .openCredits(w.strategy.id)
    .filter((c) => c.reservedForLane !== null);
const ops = () => listBridgeOps(store());
const consumedBy = (opId: string) => store().db.prepare("SELECT id FROM credits WHERE batch_id = ?").all(`lane:${opId}`) as { id: string }[];

beforeEach(async () => {
  w = await laneWorld();
  clock = { now: T0 };
  relay = new FakeRelay();
  relay.now = () => clock.now;
  vault = { unlocked: true };
  funder = new LaneFunder({ store: store(), chains: w.rig.app.chains, vault, bus: w.rig.app.bus, config: { allowLive: true }, relay, now: () => clock.now });
});
afterEach(() => w.rig.close());

describe("when a lane transfer may start", () => {
  it.each([
    ["cross-chain is off", () => cc({ enabled: false })],
    ["automatic lane transfers are off", () => cc({ autoLanes: false })],
    ["the emergency stop is on", () => store().updateSettings({ killSwitch: true })],
  ])("moves nothing and asks Relay for nothing while %s", async (_name, off) => {
    deposit(40);
    off();
    expect(await funder.tick()).toEqual([]);
    expect(relay.asked).toHaveLength(0);
    expect(ops()).toHaveLength(0);
    expect(owed()).toHaveLength(1);
  });

  it("is blocked, not started, while the vault is locked, and asks Relay for nothing", async () => {
    deposit(40);
    vault.unlocked = false;
    expect(await funder.tick()).toMatchObject([{ outcome: "blocked", reason: "the vault is locked" }]);
    expect(relay.asked).toHaveLength(0);
    expect(ops()).toHaveLength(0);
    vault.unlocked = true;
    expect(await funder.tick()).toMatchObject([{ outcome: "started", paper: false }]);
  });

  it("makes it on paper, never live, when live trading is not allowed", async () => {
    deposit(40);
    const offline = new LaneFunder({
      store: store(),
      chains: w.rig.app.chains,
      vault,
      bus: w.rig.app.bus,
      config: { allowLive: false },
      relay,
      now: () => clock.now,
    });
    expect(await offline.tick()).toMatchObject([{ outcome: "started", paper: true }]);
    expect(ops().map((o) => o.mode)).toEqual(["paper"]);
  });
});

describe("what it waits for", () => {
  it("waits below the smallest amount the limit allows, without asking Relay", async () => {
    deposit(10); // $4 owed: moving it costs more than 0.5%
    const [r] = await funder.tick();
    expect(r).toMatchObject({ outcome: "waiting" });
    expect(r && "reason" in r && r.reason).toMatch(/Waits until \$/);
    expect(relay.asked).toHaveLength(0);
    expect(ops()).toHaveLength(0);
    expect(owed().map((c) => c.amount)).toEqual([usd(4).toString()]);
  });

  it("grows with the next deposits and then moves all of it in one transfer", async () => {
    deposit(10);
    deposit(10);
    await funder.tick();
    expect(ops()).toHaveLength(0);
    deposit(20); // $16 owed in all
    const [r] = await funder.tick();
    expect(r).toMatchObject({ outcome: "started", paper: false });
    const [op] = ops();
    expect(op?.amount).toBe(usd(16).toString());
    expect(consumedBy(op!.id)).toHaveLength(3);
    expect(owed()).toHaveLength(0);
  });

  it("waits when the fresh quote costs more than the limit, and asks again later, never raising it", async () => {
    deposit(40);
    relay.options = { costBps: 80 };
    const [r] = await funder.tick();
    expect(r).toMatchObject({ outcome: "waiting" });
    expect(ops()).toHaveLength(0);
    expect(owed()).toHaveLength(1);
    expect(relay.asked).toHaveLength(1);
    // Within its waiting time nobody is asked again.
    await funder.tick();
    expect(relay.asked).toHaveLength(1);
    clock.now += 11 * 60_000;
    relay.options = { costBps: 10 };
    expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
    expect(relay.asked).toHaveLength(2);
    expect(store().getSettings().crossChain.maxBridgeFeePct).toBe(DEFAULT_CROSS_CHAIN.maxBridgeFeePct);
  });

  it("waits, and tries again later, when Relay can't be reached", async () => {
    deposit(40);
    relay.error = new Error("network down");
    expect(await funder.tick()).toMatchObject([{ outcome: "waiting" }]);
    expect(ops()).toHaveLength(0);
    relay.error = null;
    clock.now += 5 * 60_000;
    expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
  });
});

describe("a transfer that starts", () => {
  it("consumes exactly the credits it quoted, inserts the operation and approves it by policy, in one go", async () => {
    deposit(40);
    const before = owed();
    const [r] = await funder.tick();
    expect(r).toMatchObject({ outcome: "started", paper: false });
    const [op] = ops();
    expect(op).toMatchObject({
      kind: "lane",
      mode: "live",
      state: "APPROVED",
      adapter: "relay",
      provider: "relay",
      strategyId: w.strategy.id,
      createdBy: "policy",
      approvedBy: "policy",
      sourceWalletId: w.eth.id,
      destWalletId: w.bsc.id,
      recipient: w.bsc.address,
      sourceAsset: ethUsdc(),
      amount: usd(16).toString(),
      usdValue: 16,
    });
    expect(op!.policyHash).toMatch(/^[0-9a-f]{64}$/);
    expect(op!.plan.lane?.quote.requestId).toBe(op!.plan.lane?.quote.requestId);
    expect(consumedBy(op!.id).map((c) => c.id)).toEqual(before.map((c) => c.id));
    expect(relay.asked[0]).toMatchObject({ user: w.eth.address, recipient: w.bsc.address, refundTo: w.eth.address, amount: usd(16) });
    // What the lane buys with where the money is stays: only the owed credits moved.
    expect(
      store()
        .spendableCredits(w.strategy.id, w.eth.id)
        .map((c) => c.amount),
    ).toEqual([usd(24).toString()]);
  });

  it("is not made again for the same credits on the next tick", async () => {
    deposit(40);
    await funder.tick();
    expect(await funder.tick()).toEqual([]);
    expect(ops()).toHaveLength(1);
  });

  it("quotes exactly the sum it read, and a deposit that lands while it quotes stays where it is", async () => {
    deposit(40);
    relay.during = () => void deposit(25);
    const [r] = await funder.tick();
    expect(r).toMatchObject({ outcome: "started" });
    const [op] = ops();
    expect(relay.asked[0]?.amount).toBe(usd(16));
    expect(op?.amount).toBe(usd(16).toString());
    // The new deposit's share (owed $10) is a credit of its own, still open and owed.
    expect(owed().map((c) => c.amount)).toEqual([usd(10).toString()]);
    expect(consumedBy(op!.id)).toHaveLength(1);
  });

  it("is refused, with every credit left open, when a switch is flipped while the quote is read", async () => {
    deposit(40);
    relay.during = () => void store().updateSettings({ killSwitch: true });
    const [r] = await funder.tick();
    expect(r).toMatchObject({ outcome: "waiting", reason: "the emergency stop is on" });
    expect(ops()).toHaveLength(0);
    expect(owed()).toHaveLength(1);
  });

  it("is refused when a credit was spent while the quote was read (nothing is half consumed)", async () => {
    deposit(40);
    relay.during = () =>
      void store().consumeCredits(
        owed().map((c) => c.id),
        "someone-else",
      );
    const [r] = await funder.tick();
    expect(r).toMatchObject({ outcome: "waiting" });
    expect(ops()).toHaveLength(0);
  });

  it("never uses a Relay quote that does not verify for these wallets", async () => {
    deposit(40);
    // A quote for another recipient: the funder asks for ours and verifies against ours.
    const real = relay.quote.bind(relay);
    relay.quote = async (move) => real({ ...move, recipient: "0x00000000000000000000000000000000DeaDBeef" }).then((r) => ({ ...r }));
    const [r] = await funder.tick();
    expect(r).toMatchObject({ outcome: "waiting" });
    expect(ops()).toHaveLength(0);
    expect(owed()).toHaveLength(1);
  });
});

describe("caps", () => {
  it("holds a transfer that would put more than maxInTransitUsd in transit, and moves it once the first has landed", async () => {
    cc({ maxInTransitUsd: 20 });
    deposit(40);
    expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
    deposit(40);
    clock.now += 61_000;
    expect(await funder.tick()).toMatchObject([{ outcome: "waiting", reason: expect.stringMatching(/in transit/) }]);
    expect(ops()).toHaveLength(1);
    // The first one is over: delivered, and no longer in transit.
    store().db.prepare("UPDATE bridge_ops SET state = 'DELIVERED'").run();
    clock.now += 31 * 60_000; // past the back-off of a refused group
    expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
    expect(ops()).toHaveLength(2);
  });

  it("counts a day's transfers whatever their state, and starts again the next day", async () => {
    cc({ dailyTransferUsd: 20 });
    deposit(40);
    await funder.tick();
    store().db.prepare("UPDATE bridge_ops SET state = 'DELIVERED'").run();
    deposit(40);
    clock.now += 61_000;
    expect(await funder.tick()).toMatchObject([{ outcome: "waiting", reason: expect.stringMatching(/daily/) }]);
    expect(ops()).toHaveLength(1);
    clock.now += 24 * 3_600_000;
    expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
  });

  it("does not count a transfer that failed before it signed anything", async () => {
    cc({ dailyTransferUsd: 20, maxInTransitUsd: 20 });
    deposit(40);
    await funder.tick();
    const [op] = ops();
    store().db.prepare("UPDATE bridge_ops SET state = 'FAILED' WHERE id = ?").run(op!.id);
    store().db.prepare("UPDATE credits SET batch_id = NULL WHERE batch_id = ?").run(`lane:${op!.id}`);
    clock.now += 61_000;
    expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
  });
});

describe("on paper", () => {
  beforeEach(() => {
    store().updateSettings({ tradingMode: "paper" });
  });

  it("delivers the transfer at once, credits the simulated arrival at the quoted output, and touches no real balance", async () => {
    cc({ maxInTransitUsd: 0, dailyTransferUsd: 0 });
    vault.unlocked = false;
    deposit(40);
    const [r] = await funder.tick();
    expect(r).toMatchObject({ outcome: "started", paper: true });
    const [op] = ops();
    expect(op).toMatchObject({ mode: "paper", state: "DELIVERED", kind: "lane", approvedBy: "policy", sourceTxs: [], destTxs: [] });
    expect(consumedBy(op!.id)).toHaveLength(1);
    const arrival = store()
      .openCredits(w.strategy.id)
      .find((c) => c.walletId === w.bsc.id);
    expect(arrival).toMatchObject({ simulated: true, reservedForLane: null, asset: expect.stringMatching(/^0x/) });
    // The quote's output, in the destination coin's 18 decimals: $16 less the quoted cost.
    expect(BigInt(arrival!.amount)).toBe(BigInt(op!.plan.lane!.quote.outAmount));
    expect(BigInt(arrival!.amount)).toBeGreaterThan(15n * 10n ** 18n);
    expect(store().db.prepare("SELECT transferred_from FROM credits WHERE id = ?").get(arrival!.id)).toEqual({ transferred_from: op!.id });
    // Nothing was signed, and the money is not "in transit".
    expect(owed()).toHaveLength(0);
  });

  it("uses the route model when no quote could be read, and still needs the owner's switches", async () => {
    deposit(40);
    relay.error = new Error("network down");
    const [r] = await funder.tick();
    expect(r).toMatchObject({ outcome: "started", paper: true });
    const arrival = store()
      .openCredits(w.strategy.id)
      .find((c) => c.walletId === w.bsc.id);
    expect(BigInt(arrival!.amount)).toBeLessThan(16n * 10n ** 18n);
    expect(BigInt(arrival!.amount)).toBeGreaterThan(15n * 10n ** 18n);

    deposit(40);
    clock.now += 61_000;
    cc({ autoLanes: false });
    expect(await funder.tick()).toEqual([]);
  });

  it("treats the credits of a simulated deposit as paper money even when the engine is live", async () => {
    store().updateSettings({ tradingMode: "live" });
    deposit(40, { simulated: true });
    deposit(40);
    const out = await funder.tick();
    expect(out.map((o) => ("paper" in o ? o.paper : null)).sort()).toEqual([false, true]);
    const made = ops();
    expect(made.map((o) => o.mode).sort()).toEqual(["live", "paper"]);
    // Real and simulated money are never one transfer.
    expect(made.every((o) => o.amount === usd(16).toString())).toBe(true);
  });
});

describe("what the funder leaves alone", () => {
  it("does not move what stays: the part of a deposit that is the landing lane's own is never offered to Relay", async () => {
    deposit(40);
    store().consumeCredits(
      owed().map((c) => c.id),
      "spent",
    );
    expect(await funder.tick()).toEqual([]);
    expect(relay.asked).toHaveLength(0);
    expect(store().spendableCredits(w.strategy.id, w.eth.id)).toHaveLength(1);
  });

  it("releases a held deposit with no transfer open, and plans it like any deposit", async () => {
    const d = depositOf(w.rig.app, w.eth, stable("ethereum", "USDC"), usd(10), { status: "pending", note: "lane:held" });
    expect(store().openCredits(w.strategy.id)).toHaveLength(0);
    cc({ autoLanes: false }); // released whatever the switches say
    await funder.tick();
    expect(store().getDeposit(d.id)).toMatchObject({ status: "confirmed", note: null });
    expect(store().openCredits(w.strategy.id)).toHaveLength(2);
  });
});
