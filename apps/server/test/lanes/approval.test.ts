import { vi } from "vitest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChainKey } from "@diversify/shared";
import type { ChainDriver } from "../../src/chains/types.ts";
import { getBridgeOp, listBridgeOps, transitionBridgeOp, type BridgeOpRow } from "../../src/db/bridge-store.ts";
import { BridgeEngine } from "../../src/engine/bridge.ts";
import { CctpAdapter } from "../../src/engine/bridge-cctp.ts";
import { RelayBridgeAdapter } from "../../src/engine/bridge-relay.ts";
import { laneClaims } from "../../src/engine/lane-claims.ts";
import { closeStrategy } from "../../src/engine/lifecycle.ts";
import { LaneFunder, laneCapRefusal } from "../../src/engine/lane-funder.ts";
import { closeDb, openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";
import { FeeOverCeiling } from "../../src/chains/types.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { FakeChain } from "../crosschain/harness.ts";
import { FakeRelay, approveLanes, ethUsdc, laneWorld, usd, type LaneWorld } from "./funder-rig.ts";
import { depositOf } from "./rig.ts";

// ADR 0005: a strategy's first live lane transfer, and the first after a policy change or a new lane, waits for one owner approval.

const T0 = Date.parse("2026-12-18T12:00:00.000Z");
const HOUR = 3_600_000;

let w: LaneWorld;
let relay: FakeRelay;
let clock: { now: number };
let funder: LaneFunder;
let engine: BridgeEngine;
let eth: FakeChain;
let bsc: FakeChain;
let onStarted: ReturnType<typeof vi.fn<() => void>>;
const vault = { unlocked: true, withSecret: vi.fn(async (_s: Uint8Array, _a: string, fn: (k: Uint8Array) => Promise<unknown>) => fn(new Uint8Array(32))) };

const store = () => w.rig.app.store;
const cc = (over: Record<string, unknown>) => store().updateSettings({ crossChain: { ...store().getSettings().crossChain, ...over } });
const op = (id: string): BridgeOpRow => getBridgeOp(store(), id)!;
const ops = () => listBridgeOps(store());
const owed = () =>
  store()
    .openCredits(w.strategy.id)
    .filter((c) => c.reservedForLane !== null);
const laneSwitch = (on: boolean) =>
  store()
    .db.prepare("UPDATE strategies SET lane_transfers = ? WHERE id = ?")
    .run(on ? 1 : 0, w.strategy.id);

function deposit(total = 40, simulated = false) {
  planDeposit(store(), w.eth, depositOf(w.rig.app, w.eth, ethUsdc(), usd(total), { simulated }));
}

function makeEngine(on: Store = store()): BridgeEngine {
  const drivers = new Map<ChainKey, ChainDriver>([
    ["ethereum", eth.driver()],
    ["bsc", bsc.driver()],
  ]);
  const chains = { get: (c: ChainKey) => drivers.get(c)!, enabled: () => true };
  return new BridgeEngine({
    store: on,
    chains,
    vault: vault as never,
    bus: w.rig.app.bus,
    config: { allowLive: true },
    adapter: new CctpAdapter({ chains }),
    adapters: [new RelayBridgeAdapter({ store: on, chains, client: relay, prices: w.rig.app.prices, now: () => clock.now })],
    freeBalance: async () => 10n ** 30n,
    executor: { exclusive: async (_id: string, fn: () => Promise<unknown>) => fn(), inFlight: () => false, tick: async () => undefined } as never,
    now: () => clock.now,
  });
}

beforeEach(async () => {
  w = await laneWorld();
  // laneWorld approves the strategy's lanes, as most tests start after the owner's approval: these start before it.
  store().db.prepare("DELETE FROM lane_approvals").run();
  clock = { now: T0 };
  relay = new FakeRelay();
  relay.now = () => clock.now;
  eth = new FakeChain();
  bsc = new FakeChain();
  onStarted = vi.fn<() => void>();
  funder = new LaneFunder({
    store: store(),
    prices: w.rig.app.prices,
    chains: w.rig.app.chains,
    scheduler: w.rig.app.scheduler,
    vault,
    bus: w.rig.app.bus,
    config: { allowLive: true },
    relay,
    onStarted,
    now: () => clock.now,
  });
  engine = makeEngine();
});
afterEach(() => w.rig.close());

describe("a strategy's first live transfer", () => {
  it("is a proposal: the verified quote is stored, the credits are set aside, nothing is approved or woken", async () => {
    deposit();
    const [r] = await funder.tick();
    expect(r).toMatchObject({ outcome: "proposed" });
    const [p] = ops();
    expect(p).toMatchObject({ kind: "lane", mode: "live", state: "PLANNED", createdBy: "policy", approvedBy: null, amount: usd(16).toString() });
    expect(p!.plan.lane).toMatchObject({ lanesHash: expect.any(String), policyHash: expect.any(String) });
    expect(owed()).toHaveLength(0);
    expect(onStarted).not.toHaveBeenCalled();
    expect(store().listEvents({ type: "lanes.proposal", limit: 5 })).toHaveLength(1);
    // Its money is claimed on the source wallet like a started transfer's: nobody else may take it.
    expect(laneClaims(store(), w.eth.id).get(ethUsdc())).toBe(usd(16));
  });

  it("is proposed once: while it is open, the strategy starts nothing else and asks Relay for nothing", async () => {
    deposit();
    await funder.tick();
    deposit();
    clock.now += 61_000;
    const asked = relay.asked.length;
    expect(await funder.tick()).toMatchObject([{ outcome: "waiting", reason: expect.stringMatching(/approval/) }]);
    expect(relay.asked).toHaveLength(asked);
    expect(ops()).toHaveLength(1);
  });

  it("starts by policy once the strategy's lanes and policy are approved", async () => {
    approveLanes(store(), w.strategy.id);
    deposit();
    expect(await funder.tick()).toMatchObject([{ outcome: "started", paper: false }]);
    expect(ops()[0]).toMatchObject({ state: "APPROVED", approvedBy: "policy" });
    expect(onStarted).toHaveBeenCalledOnce();
  });

  it("is proposed again after a changed fee limit", async () => {
    approveLanes(store(), w.strategy.id);
    cc({ maxBridgeFeePct: 0.6 });
    deposit();
    expect(await funder.tick()).toMatchObject([{ outcome: "proposed" }]);
  });

  it("is proposed again for a new set of lanes", async () => {
    approveLanes(store(), w.strategy.id);
    store().db.prepare("UPDATE lane_approvals SET lanes_hash = 'ethereum'").run();
    deposit();
    expect(await funder.tick()).toMatchObject([{ outcome: "proposed" }]);
  });

  it("after the owner's 'Not now' is proposed again only 6 hours later", async () => {
    deposit();
    const [r] = await funder.tick();
    const id = (r as { opId: string }).opId;
    engine.cancel(id, "owner");
    // The owner said it at the test's clock.
    store().db.prepare("UPDATE bridge_ops SET updated_at = ? WHERE id = ?").run(new Date(clock.now).toISOString(), id);
    expect(owed()).toHaveLength(1);
    clock.now += HOUR;
    expect(await funder.tick()).toMatchObject([{ outcome: "waiting" }]);
    expect(ops()).toHaveLength(1);
    clock.now += 5 * HOUR + 1_000;
    expect(await funder.tick()).toMatchObject([{ outcome: "proposed" }]);
  });

  it("is cancelled with the strategy's close, and its credits are released", async () => {
    deposit();
    const [r] = await funder.tick();
    const id = (r as { opId: string }).opId;
    closeStrategy(store(), store().getStrategy(w.strategy.id)!, { action: "release" });
    expect(op(id)).toMatchObject({ state: "FAILED" });
  });
});

describe("the strategy's own switch", () => {
  it("off: nothing of the strategy starts or is proposed, live or paper, and Relay is asked nothing", async () => {
    approveLanes(store(), w.strategy.id);
    laneSwitch(false);
    deposit();
    deposit(40, true);
    const out = await funder.tick();
    expect(out.every((o) => o.outcome === "blocked")).toBe(true);
    expect(relay.asked).toHaveLength(0);
    expect(ops()).toHaveLength(0);
  });
});

describe("on paper", () => {
  it("a simulated deposit's transfer needs no approval", async () => {
    deposit(40, true);
    expect(await funder.tick()).toMatchObject([{ outcome: "started", paper: true }]);
  });

  it("what a real deposit owes another lane never moves on paper: it stays owed until live trading", async () => {
    store().updateSettings({ tradingMode: "paper" });
    deposit();
    expect(await funder.tick()).toMatchObject([{ outcome: "blocked", reason: expect.stringMatching(/live trading is off/) }]);
    expect(ops()).toHaveLength(0);
    expect(owed()).toHaveLength(1);
    expect(relay.asked).toHaveLength(0);
  });
});

describe("before the signature", () => {
  /** A transfer made by policy (approved) whose approval row is then gone: as one made before this rule. */
  async function approvedWithoutRow(): Promise<string> {
    approveLanes(store(), w.strategy.id);
    deposit();
    const [r] = await funder.tick();
    store().db.prepare("DELETE FROM lane_approvals").run();
    return (r as { opId: string }).opId;
  }

  it("a policy-approved transfer without a matching approval is never signed, and times out with its credits back", async () => {
    const id = await approvedWithoutRow();
    await engine.step(op(id));
    expect(op(id)).toMatchObject({ state: "APPROVED", sourceTxs: [], note: expect.stringMatching(/owner's approval/) });
    expect(eth.labels()).toEqual([]);
    clock.now += 11 * 60_000;
    await engine.step(op(id));
    expect(op(id).state).toBe("FAILED");
    expect(owed()).toHaveLength(1);
  });

  it("a signed transaction is still sent and re-sent without the approval row or with the strategy's switch off", async () => {
    approveLanes(store(), w.strategy.id);
    deposit();
    const [r] = await funder.tick();
    const id = (r as { opId: string }).opId;
    await engine.step(op(id)); // the approval signed and sent
    expect(eth.labels()).toEqual(["approve"]);
    store().db.prepare("DELETE FROM lane_approvals").run();
    laneSwitch(false);
    const sends = eth.sent.length;
    clock.now += 120_000;
    await engine.step(op(id)); // still pending: re-sent, never re-signed
    expect(eth.labels()).toEqual(["approve"]);
    expect(eth.sent.length).toBeGreaterThan(sends);
  });

  it("the strategy's switch off holds a transfer that has signed nothing", async () => {
    approveLanes(store(), w.strategy.id);
    deposit();
    const [r] = await funder.tick();
    const id = (r as { opId: string }).opId;
    laneSwitch(false);
    await engine.step(op(id));
    expect(op(id)).toMatchObject({ state: "APPROVED", sourceTxs: [], note: expect.stringMatching(/off for this strategy/) });
  });
});

describe("the strategy's switch turned off at the last moment", () => {
  const flipOff = () => w.rig.call("PATCH", `/api/strategies/${w.strategy.id}/lane-transfers`, { on: false });
  async function transfer(): Promise<string> {
    approveLanes(store(), w.strategy.id);
    deposit();
    const [r] = await funder.tick();
    return (r as { opId: string }).opId;
  }

  it("while the chain answers sign()'s own reads: the key signs nothing", async () => {
    const id = await transfer();
    eth.whileReading = () => laneSwitch(false);
    await engine.step(op(id));
    expect(eth.signed).toEqual([]);
    expect(op(id)).toMatchObject({ state: "APPROVED", sourceTxs: [], note: expect.stringMatching(/off for this strategy/) });
  });

  for (const label of ["approve", "deposit"])
    it(`a signed ${label} that was never sent is dropped, not sent, and its money is free where it is`, async () => {
      const id = await transfer();
      if (label === "deposit") {
        await engine.step(op(id));
        eth.confirm(eth.last().hash);
        await engine.step(op(id));
      }
      eth.afterSign = () => store().updateSettings({ killSwitch: true }); // held back before its first send
      await engine.step(op(id));
      eth.afterSign = null;
      const { hash } = eth.last();
      expect(eth.labels().at(-1)).toBe(label);
      store().updateSettings({ killSwitch: false });
      await flipOff();
      await engine.step(op(id));
      expect(eth.sent).not.toContain(hash);
      expect(op(id)).toMatchObject({ state: "FAILED", error: expect.stringMatching(/turned off before/) });
      expect(owed().filter((c) => c.reservedForLane === "bsc")).toEqual([]);
      expect(
        store()
          .spendableCredits(w.strategy.id, w.eth.id)
          .reduce((n, c) => n + BigInt(c.amount), 0n),
      ).toBe(usd(40));
    });

  /** A deposit signed and held back before its first send, as both engines read it. */
  async function heldDeposit(): Promise<BridgeOpRow> {
    const id = await transfer();
    await engine.step(op(id));
    eth.confirm(eth.last().hash);
    await engine.step(op(id));
    eth.afterSign = () => store().updateSettings({ killSwitch: true });
    await engine.step(op(id));
    eth.afterSign = null;
    store().updateSettings({ killSwitch: false });
    expect(op(id).sourceTxs.at(-1)).toMatchObject({ label: "deposit", state: "signed" });
    return op(id);
  }
  const held = (id: string) => (store().db.prepare("SELECT COUNT(*) n FROM credits WHERE batch_id = ?").get(`lane:${id}`) as { n: number }).n;

  it("two engines on one database: one that read the row before the other sent it neither frees its money nor sends", async () => {
    const other = new Store(openDb(store().db.location()!));
    try {
      const stale = await heldDeposit();
      eth.broadcastError = new Error("timeout"); // a node may hold it all the same
      await engine.step(stale);
      expect(op(stale.id).sourceTxs.at(-1)?.sentAt).toBeDefined();
      const sends = eth.sent.length;
      eth.broadcastError = null;
      laneSwitch(false);
      await makeEngine(other).step(stale);
      expect(op(stale.id).state).toBe("SOURCE_SUBMITTED");
      expect(held(stale.id)).toBeGreaterThan(0);
      laneSwitch(true);
      await makeEngine(other).step(stale);
      expect(eth.sent.length).toBe(sends);
      expect(op(stale.id).sourceTxs.at(-1)?.sentAt).toBeDefined();
    } finally {
      closeDb(other.db);
    }
  });

  it("two engines on one database: a transaction one has dropped is never sent by the other", async () => {
    const other = new Store(openDb(store().db.location()!));
    try {
      const stale = await heldDeposit();
      laneSwitch(false);
      await makeEngine(other).step(stale);
      expect(op(stale.id).state).toBe("FAILED");
      expect(held(stale.id)).toBe(0);
      laneSwitch(true);
      await engine.step(stale);
      expect(eth.sent).not.toContain(eth.last().hash);
      expect(op(stale.id).state).toBe("FAILED");
    } finally {
      closeDb(other.db);
    }
  });

  it("two engines on one database: one that was still signing doesn't erase what the other signed and sent meanwhile", async () => {
    const id = await transfer();
    await engine.step(op(id));
    eth.confirm(eth.last().hash);
    await engine.step(op(id));
    const other = { label: "deposit", state: "submitted", sentAt: clock.now, signed: { hash: "0xother", raw: "", validity: { nonce: 1 } } };
    eth.whileReading = () =>
      void store()
        .db.prepare("UPDATE bridge_ops SET source_txs = ? WHERE id = ?")
        .run(JSON.stringify([...op(id).sourceTxs, other]), id);
    await engine.step(op(id));
    expect(op(id).sourceTxs.map((t) => t.signed.hash)).toEqual([eth.signed[0]!.signed.hash, "0xother"]);
    expect(eth.sent).not.toContain(eth.last().hash);
  });

  it("two engines on one database: one that read the row before the other signed and sent the deposit doesn't free its money", async () => {
    const other = new Store(openDb(store().db.location()!));
    try {
      const id = await transfer();
      await engine.step(op(id));
      eth.confirm(eth.last().hash);
      await engine.step(op(id)); // the approval is mined; nothing in flight
      const stale = op(id);
      await engine.step(stale); // the deposit is signed and sent
      expect(op(id).sourceTxs.at(-1)).toMatchObject({ label: "deposit", state: "submitted" });
      clock.now = stale.plan.lane!.quote.expiresAt * 1000;
      await makeEngine(other).step(stale);
      expect(op(id).state).toBe("SOURCE_SUBMITTED");
      expect(held(id)).toBeGreaterThan(0);
      expect(eth.labels()).toEqual(["approve", "deposit"]);
    } finally {
      closeDb(other.db);
    }
  });

  it("a row that changed since it was read isn't moved on what it said, and money a transaction may take is never freed", async () => {
    const stale = await heldDeposit();
    const { id } = stale;
    // The money may leave: whoever asks, and whatever row they saw.
    expect(transitionBridgeOp(store(), id, ["SOURCE_SUBMITTED"], { state: "FAILED" })).toBeNull();
    expect(transitionBridgeOp(store(), id, ["SOURCE_SUBMITTED"], { state: "FAILED" }, stale)).toBeNull();
    transitionBridgeOp(store(), id, ["SOURCE_SUBMITTED"], { note: "waiting", nextCheckAt: 5 }); // no fact changed
    expect(transitionBridgeOp(store(), id, ["SOURCE_SUBMITTED"], { note: "again" }, stale)).not.toBeNull();
    const sourceTxs = stale.sourceTxs.map((t) => (t.label === "deposit" ? { ...t, state: "confirmed" as const } : t));
    transitionBridgeOp(store(), id, ["SOURCE_SUBMITTED"], { sourceTxs });
    expect(transitionBridgeOp(store(), id, ["SOURCE_SUBMITTED"], { state: "SOURCE_CONFIRMED" }, stale)).toBeNull();
    expect(transitionBridgeOp(store(), id, ["SOURCE_SUBMITTED"], { state: "FAILED" }, op(id))).toBeNull();
    expect(held(id)).toBeGreaterThan(0);
  });

  it("an approval signed and never sent is dropped, not sent, once its order has expired", async () => {
    const id = await transfer();
    eth.afterSign = () => store().updateSettings({ killSwitch: true });
    await engine.step(op(id));
    eth.afterSign = null;
    store().updateSettings({ killSwitch: false });
    expect(op(id).sourceTxs).toMatchObject([{ label: "approve", state: "signed" }]);
    clock.now = op(id).plan.lane!.quote.expiresAt * 1000 + 10_000;
    await engine.step(op(id));
    expect(eth.sent).toEqual([]);
    expect(op(id)).toMatchObject({ state: "FAILED", error: expect.stringMatching(/^The approve was signed but never sent/) });
    expect(held(id)).toBe(0);
  });

  it("nothing is signed when its order comes within a minute of its end while the chain answers", async () => {
    relay.options = { ttlSec: 200 };
    const id = await transfer();
    eth.whileReading = () => {
      clock.now += 150_000;
    };
    await engine.step(op(id));
    expect(eth.signed).toEqual([]);
  });

  it("a crash while dropping leaves all of it or nothing, and a row half dropped by an older version ends, its money free", async () => {
    const { id } = await heldDeposit();
    laneSwitch(false);
    store().db.exec("CREATE TRIGGER crash BEFORE UPDATE OF batch_id ON credits BEGIN SELECT RAISE(ABORT, 'crash'); END");
    await engine.step(op(id));
    expect(op(id).sourceTxs.at(-1)).toMatchObject({ state: "signed" });
    expect(op(id).state).toBe("SOURCE_SUBMITTED");
    store().db.exec("DROP TRIGGER crash");
    const txs = op(id).sourceTxs.map((t) => (t.label === "deposit" ? { ...t, state: "expired" } : t));
    store().db.prepare("UPDATE bridge_ops SET source_txs = ? WHERE id = ?").run(JSON.stringify(txs), id);
    laneSwitch(true); // even so: it is never signed again
    const signed = eth.signed.length;
    await engine.step(op(id));
    expect(op(id).state).toBe("FAILED");
    expect(eth.signed.length).toBe(signed);
    expect(held(id)).toBe(0);
  });

  it("nothing is signed on a price or a quote that grew old while the chain answered, nor under too low a fee ceiling: it waits", async () => {
    const id = await transfer();
    vi.mocked(w.rig.app.prices.limitGoodUntil).mockImplementation(() => Date.now() + 5_000);
    eth.whileReading = () => {
      clock.now += 6_000;
    };
    await engine.step(op(id));
    expect(eth.signed).toEqual([]);
    expect(op(id)).toMatchObject({ state: "APPROVED", attempts: 0, note: expect.stringMatching(/grew old/) });
    vi.mocked(w.rig.app.prices.limitGoodUntil).mockReturnValue(Number.POSITIVE_INFINITY);
    clock.now = T0 + 9 * 60_000 + 58_000; // the quote is good for ten minutes
    eth.whileReading = () => {
      clock.now += 3_000;
    };
    await engine.step(op(id));
    expect(eth.signed).toEqual([]);
    clock.now = T0 + 60_000;
    eth.whileReading = () => {
      throw new FeeOverCeiling("the network fee is too close");
    };
    await engine.step(op(id));
    expect(op(id)).toMatchObject({ state: "APPROVED", attempts: 0, note: expect.stringMatching(/too close/) });
    eth.whileReading = null;
    await engine.step(op(id));
    expect(eth.labels()).toEqual(["approve"]);
  });

  it("a signed transaction a node may hold is sent again, never dropped", async () => {
    const id = await transfer();
    eth.broadcastError = new Error("node unreachable");
    await engine.step(op(id));
    eth.broadcastError = null;
    await flipOff();
    const tries = eth.sent.length;
    clock.now += 120_000;
    await engine.step(op(id));
    expect(eth.sent.length).toBeGreaterThan(tries);
    expect(op(id).state).toBe("SOURCE_SUBMITTED");
  });
});

describe("after the security review", () => {
  it("an approved transfer made under one policy is not signed after the owner changes the limits (P1 -> P2)", async () => {
    approveLanes(store(), w.strategy.id);
    deposit();
    const [r] = await funder.tick();
    const id = (r as { opId: string }).opId;
    cc({ maxInTransitUsd: 450 });
    await engine.step(op(id));
    expect(op(id)).toMatchObject({ state: "APPROVED", sourceTxs: [], note: expect.stringMatching(/owner's approval/) });
    expect(eth.labels()).toEqual([]);
  });

  it("every new signature is gated, not only the first: the deposit after a confirmed approve waits for the switch", async () => {
    approveLanes(store(), w.strategy.id);
    deposit();
    const [r] = await funder.tick();
    const id = (r as { opId: string }).opId;
    await engine.step(op(id)); // the token approval: signed and sent
    expect(eth.labels()).toEqual(["approve"]);
    eth.confirm(eth.last().hash);
    laneSwitch(false);
    clock.now += 60_000;
    await engine.step(op(id));
    await engine.step(op(id));
    expect(eth.labels()).toEqual(["approve"]);
  });

  it("an old approval never revives: P1 approved, the limits changed to P2 and back to P1 asks again", async () => {
    approveLanes(store(), w.strategy.id);
    const before = store().getSettings().crossChain.maxInTransitUsd;
    cc({ maxInTransitUsd: before + 50 });
    cc({ maxInTransitUsd: before });
    deposit();
    expect(await funder.tick()).toMatchObject([{ outcome: "proposed" }]);
  });

  it("a proposal with no answer ends after 24 hours: its money owed again, audited, and a fresh one is proposed", async () => {
    deposit();
    const [r] = await funder.tick();
    const id = (r as { opId: string }).opId;
    clock.now += 24 * HOUR + 1_000;
    await funder.tick();
    expect(op(id)).toMatchObject({ state: "FAILED", approvedBy: null, error: expect.stringMatching(/24 h/) });
    expect(store().listEvents({ type: "lanes.proposal_expired", limit: 5 })).toHaveLength(1);
    expect(ops().filter((o) => o.state === "PLANNED")).toHaveLength(1);
  });

  it("an open proposal moves nothing: it counts against no cap, until it is approved", async () => {
    deposit();
    await funder.tick();
    const limits = { ...store().getSettings().crossChain, maxInTransitUsd: 20, dailyTransferUsd: 20 };
    expect(laneCapRefusal(store(), limits, 16, clock.now)).toBeNull();
    store().db.prepare("UPDATE bridge_ops SET state = 'APPROVED'").run();
    expect(laneCapRefusal(store(), limits, 16, clock.now)).toMatch(/limit/);
  });
});

describe("review minors", () => {
  it("the daily cap counts a transfer on the day it was approved, not the day it was proposed", async () => {
    deposit();
    const [r] = await funder.tick();
    const id = (r as { opId: string }).opId;
    // Proposed yesterday before midnight, approved today.
    store()
      .db.prepare("UPDATE bridge_ops SET state = 'APPROVED', created_at = ?, approved_at = ? WHERE id = ?")
      .run(new Date(T0 - 13 * HOUR).toISOString(), new Date(T0).toISOString(), id);
    const limits = { ...store().getSettings().crossChain, maxInTransitUsd: 1_000, dailyTransferUsd: 20 };
    expect(laneCapRefusal(store(), limits, 16, clock.now)).toMatch(/daily limit/);
  });

  it("a change of the strategy's lanes drops its approvals of another lane set, so an old one never revives (L1 -> L2 -> L1)", () => {
    approveLanes(store(), w.strategy.id);
    expect(store().db.prepare("SELECT 1 FROM lane_approvals").all()).toHaveLength(1);
    store().addLane(w.strategy.id, "solana", w.eth.id);
    expect(store().db.prepare("SELECT 1 FROM lane_approvals").all()).toHaveLength(0);
  });
});
