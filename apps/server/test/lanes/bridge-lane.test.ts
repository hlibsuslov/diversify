import "../cheap-kdf.ts";
import { vi } from "vitest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChainKey } from "@diversify/shared";
import type { ChainDriver } from "../../src/chains/types.ts";
import { fundingSources } from "../../src/api/funding.ts";
import { walletResiduals } from "../../src/engine/residuals.ts";
import { approvalHolder, failedMovesInARow, getBridgeOp, type BridgeOpRow } from "../../src/db/bridge-store.ts";
import { releaseHeldDeposits } from "../../src/engine/lane-holds.ts";
import { type BridgeDeps, BridgeEngine, BridgeError } from "../../src/engine/bridge.ts";
import { CctpAdapter } from "../../src/engine/bridge-cctp.ts";
import { RelayBridgeAdapter } from "../../src/engine/bridge-relay.ts";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { gateOf, groupWaits } from "../../src/engine/lane-waits.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { reconcile, reconcileStrategy } from "../../src/engine/reconcile.ts";
import { stuckOperations } from "../../src/engine/stuck.ts";
import { FakeChain } from "../crosschain/harness.ts";
import { FakeRelay, approveLanes, ethUsdc, laneWorld, usd, type LaneWorld } from "./funder-rig.ts";
import { depositOf, stable } from "./rig.ts";

const T0 = Date.parse("2026-12-18T12:00:00.000Z");
const FILL = `0x${"f1".repeat(32)}`;
const REFUND = `0x${"e2".repeat(32)}`;
const NEVER_MINED = "The deposit was replaced by another transaction and can never be mined. Nothing was deposited.";
/** The address Relay's solver pays from on EVM chains. */
const SOLVER = "0xf70da97812cb96acdf810712aa562db8dfa3dbef";
/** A payment of Relay's as the monitor stores it while the transfer is under way. */
const relayPaid = (txHash: string) => ({ txHash, status: "pending" as const, note: "lane:held", fromAddress: SOLVER, blockTime: clock.now });

let w: LaneWorld;
let relay: FakeRelay;
let clock: { now: number };
let funder: LaneFunder;
let engine: BridgeEngine;
let eth: FakeChain;
let bsc: FakeChain;
const vault = { unlocked: true, withSecret: vi.fn(async (_s: Uint8Array, _a: string, fn: (k: Uint8Array) => Promise<unknown>) => fn(new Uint8Array(32))) };

const store = () => w.rig.app.store;
const config = { allowLive: true };

function makeEngine(hooks: Pick<BridgeDeps, "onCredited" | "onAwaited" | "onNeverLanded"> = {}): BridgeEngine {
  const drivers = new Map<ChainKey, ChainDriver>([
    ["ethereum", eth.driver()],
    ["bsc", bsc.driver()],
  ]);
  const chains = { get: (c: ChainKey) => drivers.get(c)!, enabled: () => true };
  return new BridgeEngine({
    store: store(),
    chains,
    vault: vault as never,
    bus: w.rig.app.bus,
    config,
    adapter: new CctpAdapter({ chains }),
    adapters: [new RelayBridgeAdapter({ store: store(), chains, client: relay, prices: w.rig.app.prices, now: () => clock.now })],
    freeBalance: async () => 10n ** 30n,
    executor: { exclusive: async (_id: string, fn: () => Promise<unknown>) => fn(), inFlight: () => false, tick: async () => undefined } as never,
    now: () => clock.now,
    ...hooks,
  });
}

const op = (id: string): BridgeOpRow => getBridgeOp(store(), id)!;
const step = async (id: string): Promise<BridgeOpRow> => {
  await engine.step(op(id));
  return op(id);
};
const credits = () => store().db.prepare("SELECT * FROM credits ORDER BY created_at, rowid").all() as Record<string, unknown>[];
const open = () => store().openCredits(w.strategy.id);

/** A deposit on the Ethereum wallet of `total` USD, then one funder round: returns the transfer that started. */
async function started(total = 40): Promise<BridgeOpRow> {
  planDeposit(store(), w.eth, depositOf(w.rig.app, w.eth, ethUsdc(), usd(total)));
  const [r] = await funder.tick();
  if (r?.outcome !== "started") throw new Error(`not started: ${JSON.stringify(r)}`);
  return op(r.opId);
}

/** Drives a started transfer until its deposit is signed, confirmed and read, and it waits for the fill. */
async function toPending(id: string): Promise<BridgeOpRow> {
  await step(id); // approval signed
  eth.confirm(eth.last().hash);
  await step(id); // approval seen
  await step(id); // deposit signed
  expect(eth.labels()).toEqual(["approve", "deposit"]);
  eth.confirm(eth.last().hash);
  await step(id); // deposit confirmed and read
  await step(id); // SOURCE_CONFIRMED -> BRIDGE_PENDING
  expect(op(id).state).toBe("BRIDGE_PENDING");
  return op(id);
}

/** What the monitor records when the solver pays the destination wallet. */
const fill = (o: BridgeOpRow, amount = BigInt(o.plan.lane!.quote.outAmount), txHash = FILL) =>
  depositOf(w.rig.app, w.bsc, o.destAsset, amount, relayPaid(txHash));

beforeEach(async () => {
  w = await laneWorld();
  clock = { now: T0 };
  relay = new FakeRelay();
  relay.now = () => clock.now;
  eth = new FakeChain();
  eth.allowance = 10n ** 30n; // the node shows what a mined approval allows
  bsc = new FakeChain();
  funder = new LaneFunder({
    store: store(),
    prices: w.rig.app.prices,
    chains: w.rig.app.chains,
    scheduler: w.rig.app.scheduler,
    vault,
    bus: w.rig.app.bus,
    config,
    relay,
    now: () => clock.now,
  });
  engine = makeEngine();
});
afterEach(() => w.rig.close());

describe("a lane transfer that arrives", () => {
  it("is signed from the verified quote, filled, credited once on the destination wallet and delivered", async () => {
    const started1 = await started();
    const id = started1.id;
    await toPending(id);
    // Relay's own words are not enough: the fill counts when the destination wallet shows it.
    relay.answer(op(id).plan.lane!.quote.requestId, "success", [FILL]);
    expect((await step(id)).state).toBe("BRIDGE_PENDING");
    const paid = fill(op(id), BigInt(op(id).plan.lane!.quote.outAmount) - 5n);
    expect((await step(id)).state).toBe("DESTINATION_RECEIVED");
    expect(op(id).receivedAmount).toBe(paid.amount);
    expect((await step(id)).state).toBe("SETTLED");
    expect((await step(id)).state).toBe("DELIVERED");

    const arrival = credits().filter((c) => c.transferred_from === id);
    expect(arrival).toHaveLength(1);
    expect(arrival[0]).toMatchObject({
      strategy_id: w.strategy.id,
      wallet_id: w.bsc.id,
      asset: op(id).destAsset,
      amount: paid.amount,
      reserved_for_lane: null,
      simulated: 0,
      batch_id: null,
    });
    // It is the destination lane's to spend, where it is; the money that left is not the pot's any more.
    expect(
      store()
        .spendableCredits(w.strategy.id, w.bsc.id)
        .map((c) => c.amount),
    ).toEqual([paid.amount]);
    expect(store().getDeposit(paid.id)).toMatchObject({ status: "ignored", note: `lane:${id}` });
    expect(credits().filter((c) => c.batch_id === `lane:${id}`)).toHaveLength(1);
    // Every transaction was the verified quote's: an exact approval, then the deposit, both from the strategy's own wallet.
    expect(eth.signed.map((s) => s.tx.label)).toEqual(["approve", "deposit"]);
    expect(bsc.signed).toHaveLength(0);
  });

  it("credits an arrival once, whatever steps it twice (a restart, a second engine with the old row)", async () => {
    const { id } = await started();
    await toPending(id);
    relay.answer(op(id).plan.lane!.quote.requestId, "success", [FILL]);
    fill(op(id));
    await step(id); // DESTINATION_RECEIVED
    const stale = op(id);
    const other = makeEngine(); // as after a restart
    await Promise.all([engine.step(stale), other.step(stale), other.step(stale)]);
    expect(op(id).state).toBe("SETTLED");
    expect(credits().filter((c) => c.transferred_from === id)).toHaveLength(1);
    // And the guard holds even if something tried to add it a second time.
    expect(
      store().addCredit({ strategyId: w.strategy.id, walletId: w.bsc.id, depositId: null, asset: op(id).destAsset, amount: "1", transferredFrom: id }),
    ).toBe(false);
    await other.step(op(id));
    expect(op(id).state).toBe("DELIVERED");
    expect(credits().filter((c) => c.transferred_from === id)).toHaveLength(1);
  });

  it("asks for the owner when the destination wallet received less than the order guarantees", async () => {
    const { id } = await started();
    await toPending(id);
    relay.answer(op(id).plan.lane!.quote.requestId, "success", [FILL]);
    fill(op(id), BigInt(op(id).plan.lane!.quote.minOut) - 1n);
    expect((await step(id)).state).toBe("RECOVERY_REQUIRED");
    expect(credits().filter((c) => c.transferred_from === id)).toHaveLength(0);
  });

  it("never takes an earlier deposit for the fill, whatever Relay's status names", async () => {
    // A real $5k deposit, credited long before the transfer: a status naming its transaction must not credit it again.
    const OLD = `0x${"a".repeat(64)}`;
    const { id } = await started();
    depositOf(w.rig.app, w.bsc, op(id).destAsset, BigInt(op(id).plan.lane!.quote.outAmount) * 100n, { txHash: OLD });
    await toPending(id);
    relay.answer(op(id).plan.lane!.quote.requestId, "success", [OLD]);
    expect((await step(id)).state).toBe("BRIDGE_PENDING");
    expect(credits().filter((c) => c.transferred_from === id)).toHaveLength(0);
  });

  it("asks for the owner when the transaction Relay names paid more than the transfer can", async () => {
    const { id } = await started();
    await toPending(id);
    relay.answer(op(id).plan.lane!.quote.requestId, "success", [FILL]);
    fill(op(id), BigInt(op(id).plan.lane!.quote.outAmount) * 2n);
    expect((await step(id)).state).toBe("RECOVERY_REQUIRED");
    expect(credits().filter((c) => c.transferred_from === id)).toHaveLength(0);
  });

  it("asks for the owner, crediting nothing, when Relay says the transfer failed without a refund", async () => {
    const { id } = await started();
    await toPending(id);
    relay.answer(op(id).plan.lane!.quote.requestId, "failure");
    expect((await step(id)).state).toBe("RECOVERY_REQUIRED");
    expect(credits().filter((c) => c.transferred_from === id)).toHaveLength(0);
  });

  it("asks for the owner when neither a fill nor a refund shows by the deadline", async () => {
    const { id } = await started();
    await toPending(id);
    clock.now += 7 * 3_600_000;
    expect((await step(id)).state).toBe("RECOVERY_REQUIRED");
  });
});

describe("how soon a lane transfer goes on", () => {
  const credited = vi.fn();
  const awaited = vi.fn();
  /** The engine's own loop on a simulated clock; a transaction is mined a second after it was signed. */
  async function running(): Promise<string> {
    const { id } = await started();
    credited.mockReset();
    awaited.mockReset();
    engine = makeEngine({ onCredited: credited, onAwaited: awaited });
    vi.useFakeTimers({ now: T0, toFake: ["Date", "setTimeout", "clearTimeout"] });
    engine.start();
    return id;
  }
  /** Moves the clock on until `done`, at most `maxMs`; returns how long it took. */
  async function until(maxMs: number, done: () => boolean): Promise<number> {
    const from = clock.now;
    const mined = new Map<string, number>();
    while (!done() && clock.now - from < maxMs) {
      clock.now += 100;
      await vi.advanceTimersByTimeAsync(100);
      for (const s of eth.signed) {
        if (!mined.has(s.signed.hash)) mined.set(s.signed.hash, clock.now);
        else if (clock.now - mined.get(s.signed.hash)! === 1_000) eth.confirm(s.signed.hash);
      }
    }
    return clock.now - from;
  }
  afterEach(() => {
    engine.stop();
    vi.useRealTimers();
  });

  it("signs, sees the deposit mined and credits a fill that came 2 s later, all within 15 s, and wakes who spends it", async () => {
    const id = await running();
    await until(30_000, () => op(id).state === "BRIDGE_PENDING");
    expect(awaited).toHaveBeenCalledExactlyOnceWith("bsc");
    await until(2_000, () => false);
    relay.answer(op(id).plan.lane!.quote.requestId, "success", [FILL]);
    fill(op(id));
    expect(await until(30_000, () => op(id).state === "DELIVERED")).toBeLessThanOrEqual(3_000);
    expect(clock.now - T0).toBeLessThanOrEqual(15_000);
    expect(credited).toHaveBeenCalledTimes(1);
  });

  it("asks Relay every 2 s for a minute, then every 15 s, and once a minute after five", async () => {
    const id = await running();
    await until(30_000, () => op(id).state === "BRIDGE_PENDING");
    const asked = vi.spyOn(relay, "status");
    const during = async (ms: number) => {
      asked.mockClear();
      await until(ms, () => false);
      return asked.mock.calls.length;
    };
    const first = await during(60_000);
    expect(first).toBeGreaterThanOrEqual(25);
    expect(first).toBeLessThanOrEqual(31);
    expect(await during(240_000)).toBeLessThanOrEqual(18);
    expect(await during(600_000)).toBeLessThanOrEqual(12);
  });

  it("credits a fill the moment the monitor has recorded it, however far the next look at Relay is", async () => {
    const id = await running();
    await until(30_000, () => op(id).state === "BRIDGE_PENDING");
    await until(6 * 60_000, () => false); // by now Relay is asked once a minute
    relay.answer(op(id).plan.lane!.quote.requestId, "success", [FILL]);
    fill(op(id));
    engine.arrivalSeen(w.bsc.id);
    expect(await until(60_000, () => op(id).state === "DELIVERED")).toBeLessThanOrEqual(500);
  });

  it("looks once when a payment was recorded that Relay does not call the fill yet, then keeps its own pace: a wake starts no circle", async () => {
    const id = await running();
    await until(30_000, () => op(id).state === "BRIDGE_PENDING");
    await until(6 * 60_000, () => false);
    const asked = vi.spyOn(relay, "status");
    fill(op(id));
    engine.arrivalSeen(w.bsc.id);
    engine.arrivalSeen(w.eth.id);
    await until(5_000, () => false);
    expect(asked).toHaveBeenCalledTimes(1);
    await until(175_000, () => false);
    expect(asked.mock.calls.length).toBeLessThanOrEqual(4);
    // A wallet nothing waits on wakes nothing.
    asked.mockClear();
    engine.arrivalSeen("no-such-wallet");
    await until(1_000, () => false);
    expect(asked).not.toHaveBeenCalled();
  });

  it("a node that doesn't show the mined approval yet ends nothing: the deposit waits a moment, and is signed above the approval's nonce at its block", async () => {
    const { id } = await started();
    await step(id);
    eth.confirm(eth.last().hash);
    // The node asked is one block behind the one that gave the receipt.
    eth.allowance = 0n;
    eth.simulation = { ok: false, error: "execution reverted: ERC20: transfer amount exceeds allowance" };
    const waiting = await step(id);
    expect(waiting).toMatchObject({
      state: "SOURCE_SUBMITTED",
      attempts: 0,
      note: "Waiting: the approval is mined but the node does not show the allowance yet",
    });
    expect(waiting.nextCheckAt - clock.now).toBeLessThanOrEqual(2_000);
    expect(eth.labels()).toEqual(["approve"]);
    eth.allowance = 10n ** 30n;
    eth.simulation = { ok: true, error: null };
    clock.now += 2_000;
    await step(id);
    expect(eth.labels()).toEqual(["approve", "deposit"]);
    expect(eth.readAt.at(-1)).toEqual({ atBlock: 100n });
    expect(eth.signedWith.at(-1)).toMatchObject({ atBlock: 100n, minNonce: eth.signed[0]!.signed.validity.nonce! + 1 });
  });

  it("signs the deposit in the step that sees the approval mined: no second look, no fixed wait", async () => {
    const { id } = await started();
    await step(id);
    expect(eth.labels()).toEqual(["approve"]);
    eth.confirm(eth.last().hash);
    expect((await step(id)).note).toBe("deposit signed");
    expect(eth.labels()).toEqual(["approve", "deposit"]);
    expect(eth.sent).toContain(eth.last().hash);
  });

  it("still signs no deposit after a mined approval while a switch is off, and signs it once the switch is back", async () => {
    const { id } = await started();
    await step(id);
    eth.confirm(eth.last().hash);
    store().updateSettings({ killSwitch: true });
    expect((await step(id)).note).toBe("Waiting: the emergency stop is on");
    expect(eth.labels()).toEqual(["approve"]);
    store().updateSettings({ killSwitch: false });
    await step(id);
    expect(eth.labels()).toEqual(["approve", "deposit"]);
  });

  it("does not spin on an operation whose step changes nothing", async () => {
    const id = await running();
    const steps = vi.spyOn(engine, "step").mockResolvedValue(undefined);
    await until(20_000, () => false);
    expect(op(id).state).toBe("APPROVED");
    expect(steps.mock.calls.length).toBeLessThanOrEqual(4);
  });
});

describe("a lane transfer that is refunded", () => {
  it("credits the refund to the source wallet, owed to the destination lane again", async () => {
    const { id } = await started();
    await toPending(id);
    relay.answer(op(id).plan.lane!.quote.requestId, "refund", [REFUND]);
    const refund = depositOf(w.rig.app, w.eth, ethUsdc(), usd(16), relayPaid(REFUND));
    expect((await step(id)).state).toBe("SETTLED");
    const back = credits().filter((c) => c.transferred_from === id);
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ wallet_id: w.eth.id, asset: ethUsdc(), amount: refund.amount, reserved_for_lane: "bsc", batch_id: null });
    expect(store().getDeposit(refund.id)).toMatchObject({ status: "ignored", note: `lane:${id}` });
    // Owed again: the funder moves it with the next round, and the pot of the lane it landed on does not spend it.
    expect(
      store()
        .spendableCredits(w.strategy.id, w.eth.id)
        .every((c) => c.reservedForLane === null),
    ).toBe(true);
    clock.now += 61_000;
    expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
  });
});

describe("a lane whose transfers Relay keeps refunding", () => {
  /** The clock of the engine and of the rows it writes, moved together. */
  const later = (ms: number) => {
    clock.now += ms;
    vi.setSystemTime(clock.now);
  };
  const deposit = (total: number) => planDeposit(store(), w.eth, depositOf(w.rig.app, w.eth, ethUsdc(), usd(total)));
  /** One funder round: the transfer it started, or why the money waits. */
  async function round(): Promise<{ id: string } | { reason: string }> {
    const [r] = await funder.tick();
    if (r?.outcome === "started") return { id: r.opId };
    return { reason: r && "reason" in r ? r.reason : "nothing owed" };
  }
  async function pending(id: string): Promise<void> {
    await step(id); // approval signed
    eth.confirm(eth.last().hash);
    await step(id); // approval seen, deposit signed
    if (eth.labels().at(-1) !== "deposit") await step(id);
    eth.confirm(eth.last().hash);
    await step(id);
    await step(id);
    expect(op(id).state).toBe("BRIDGE_PENDING");
  }
  let refunds = 0;
  /** Relay gives back 99% of a transfer on the source wallet; the transfer ends delivered, its money owed again. */
  async function refund(id: string): Promise<void> {
    await pending(id);
    const hash = `0x${(0xa0 + refunds++).toString(16).repeat(32)}`;
    relay.answer(op(id).plan.lane!.quote.requestId, "refund", [hash]);
    depositOf(w.rig.app, w.eth, ethUsdc(), (BigInt(op(id).amount) * 99n) / 100n, relayPaid(hash));
    expect((await step(id)).state).toBe("SETTLED");
    expect((await step(id)).state).toBe("DELIVERED");
  }
  async function arrive(id: string): Promise<void> {
    await pending(id);
    const hash = `0x${(0xa0 + refunds++).toString(16).repeat(32)}`;
    relay.answer(op(id).plan.lane!.quote.requestId, "success", [hash]);
    fill(op(id), undefined, hash);
    await step(id);
    await step(id);
    expect((await step(id)).state).toBe("DELIVERED");
  }
  const startedId = async (): Promise<string> => {
    const r = await round();
    if (!("id" in r)) throw new Error(`not started: ${r.reason}`);
    return r.id;
  };

  beforeEach(() => {
    refunds = 0;
    vi.useFakeTimers({ now: T0, toFake: ["Date"] });
  });
  afterEach(() => vi.useRealTimers());

  it("is tried again at once after the first refund, and waits longer after each further one", async () => {
    deposit(4_000);
    const waited: number[] = [];
    for (let i = 0; i < 5; i++) {
      const from = clock.now;
      for (;;) {
        const r = await round();
        if ("id" in r) {
          await refund(r.id);
          break;
        }
        expect(r.reason).toMatch(/^Relay returned the last \d+ transfers; the next try waits$/);
        later(30_000);
      }
      waited.push((clock.now - from) / 60_000);
    }
    expect(waited).toEqual([0, 0, 1, 2, 4]);
    const [waiting] = await groupWaits(
      { store: store(), chains: w.rig.app.chains, config, vault, scheduler: w.rig.app.scheduler },
      store().getStrategy(w.strategy.id)!,
      clock.now,
    );
    expect(waiting?.note.wait).toMatchObject({ code: "provider", at: new Date(clock.now + 8 * 60_000).toISOString() });
  });

  it("starts at once again after a transfer that arrived: one refund, then a success, is no row of refunds", async () => {
    deposit(4_000);
    await refund(await startedId());
    await arrive(await startedId());
    deposit(4_000);
    await refund(await startedId());
    expect(await round()).toHaveProperty("id");
  });

  it("a refund the owner settled by hand is no refund of Relay's in the lane's row, also once the transfer is DELIVERED", async () => {
    const { id } = await started();
    await toPending(id);
    relay.answer(op(id).plan.lane!.quote.requestId, "failure");
    expect((await step(id)).state).toBe("RECOVERY_REQUIRED");
    const back = depositOf(w.rig.app, w.eth, ethUsdc(), usd(16), { txHash: REFUND, status: "pending", note: "lane:held" });
    expect(engine.resolveLane(id, { confirm: true, outcome: "refunded", amount: back.amount, txHash: REFUND }, "owner")).toMatchObject({ state: "SETTLED" });
    const pair = [w.strategy.id, w.eth.id, ethUsdc(), "bsc"] as const;
    expect(failedMovesInARow(store(), pair).count).toBe(0);
    expect((await step(id)).state).toBe("DELIVERED"); // the note that said "Settled by" is written over here
    expect(failedMovesInARow(store(), pair).count).toBe(0);
  });

  it("does not count a transfer the owner cancelled: the row of refunds ends there", async () => {
    deposit(4_000);
    await refund(await startedId());
    expect(engine.cancel(await startedId(), "owner").state).toBe("FAILED");
    expect(await round()).toHaveProperty("id");
  });

  it("does not hold the first retry of a transfer whose deposit never landed", async () => {
    deposit(4_000);
    const id = await startedId();
    await step(id);
    eth.confirm(eth.last().hash);
    await step(id);
    if (eth.labels().at(-1) !== "deposit") await step(id);
    const sent = op(id).sourceTxs.map((t) => (t.label === "deposit" ? { ...t, state: "expired" } : t));
    store().db.prepare("UPDATE bridge_ops SET state = 'FAILED', source_txs = ?, error = ? WHERE id = ?").run(JSON.stringify(sent), NEVER_MINED, id);
    store().db.prepare("UPDATE credits SET batch_id = NULL WHERE batch_id = ?").run(`lane:${id}`);
    expect(await round()).toHaveProperty("id");
  });

  it("tells the owner when a refund is short by more than the transfer was quoted to cost", async () => {
    deposit(4_000);
    const id = await startedId();
    await refund(id);
    const [event] = store().listEvents({ type: "lanes.refund_short", limit: 5 });
    expect(event).toMatchObject({ level: "error" });
    expect(event?.message).toBe(`Relay refunded 1,584 USDC of 1,600 USDC: 16 USDC less, more than the transfer was quoted to cost`);
  });

  it("says nothing of a refund that is short by no more than the quoted cost", async () => {
    deposit(4_000);
    const id = await startedId();
    await pending(id);
    relay.answer(op(id).plan.lane!.quote.requestId, "refund", [REFUND]);
    depositOf(w.rig.app, w.eth, ethUsdc(), BigInt(op(id).amount) - usd(1), relayPaid(REFUND));
    expect((await step(id)).state).toBe("SETTLED");
    expect(store().listEvents({ type: "lanes.refund_short", limit: 5 })).toHaveLength(0);
  });
});

describe("two transfers of one coin from one wallet", () => {
  // An ERC-20 approval is one number per spender: a second transfer's approval would replace the first one's, or its deposit spend it.
  const HELD = "Waiting: another transfer of this coin from this wallet has its approval out and its deposit not mined yet";
  /** A's approval is mined; B, of the same coin and wallet, is started after it. */
  async function approvedThenSecond(): Promise<[string, string]> {
    const a = await started(100);
    await step(a.id);
    eth.confirm(eth.last().hash);
    return [a.id, (await started(50)).id];
  }

  it("the second signs nothing from the first one's approval until its deposit is mined, a node behind included", async () => {
    const [a, b] = await approvedThenSecond();
    eth.allowance = 0n; // the node asked is a block behind
    expect((await step(a)).note).toMatch(/does not show the allowance yet/);
    clock.now += 1_000;
    expect(await step(b)).toMatchObject({ state: "APPROVED", sourceTxs: [], note: HELD });
    expect(eth.labels()).toEqual(["approve"]);
    eth.allowance = 10n ** 30n;
    clock.now += 2_000;
    await step(a);
    expect(eth.labels()).toEqual(["approve", "deposit"]);
    expect((await step(b)).sourceTxs).toEqual([]); // A's deposit is not mined yet
    eth.confirm(eth.last().hash);
    await step(a);
    expect(op(a).state).not.toBe("SOURCE_SUBMITTED");
    clock.now += 3_000;
    await step(b);
    expect(eth.labels()).toEqual(["approve", "deposit", "approve"]);
  });

  it("waits the same after a restart", async () => {
    const [a, b] = await approvedThenSecond();
    eth.allowance = 0n;
    await step(a); // the approval is seen mined; nothing of A is in flight
    engine = makeEngine();
    expect((await step(b)).note).toBe(HELD);
    expect(eth.labels()).toEqual(["approve"]);
  });

  it("a holder that is held back itself (the emergency stop) ends at its order's deadline, and the wallet is free again: never held for ever", async () => {
    const [a, b] = await approvedThenSecond();
    store().updateSettings({ killSwitch: true });
    expect((await step(a)).state).toBe("SOURCE_SUBMITTED");
    expect((await step(b)).state).toBe("APPROVED");
    clock.now += 3_600_000;
    expect((await step(a)).state).toBe("FAILED");
    store().updateSettings({ killSwitch: false });
    // B's own time to start is over too (its quote is as old): it ends unsigned. Nothing is left that holds the coin or the wallet.
    expect((await step(b)).state).toBe("FAILED");
    expect([op(a), op(b)].map((o) => o.error)).toEqual([expect.stringMatching(/nothing was deposited/i), expect.stringMatching(/^Not started in time/)]);
    expect(approvalHolder(store(), { ...op(b), id: "a-new-transfer" })).toBeNull();
    expect(eth.labels()).toEqual(["approve"]);
  });

  it("two that both have an approval out (rows from before this rule) don't wait for each other: the older goes on", async () => {
    const [a, b] = await approvedThenSecond();
    eth.allowance = 0n;
    await step(a);
    eth.allowance = 10n ** 30n;
    const approval = { ...op(a).sourceTxs[0]!, signed: { ...op(a).sourceTxs[0]!.signed, hash: `0x${"b7".repeat(32)}` } };
    store()
      .db.prepare("UPDATE bridge_ops SET state = 'SOURCE_SUBMITTED', source_txs = ? WHERE id = ?")
      .run(JSON.stringify([approval]), b);
    expect((await step(b)).note).toBe(HELD);
    clock.now += 2_000;
    await step(a);
    expect(eth.labels()).toEqual(["approve", "deposit"]);
  });

  it("another coin of the wallet is not held by it: only the nonce orders those", async () => {
    const a = await started(100);
    await step(a.id);
    eth.confirm(eth.last().hash);
    eth.allowance = 0n;
    await step(a.id); // A waits for its node; nothing of it is in flight
    planDeposit(store(), w.eth, depositOf(w.rig.app, w.eth, stable("ethereum", "USDT"), usd(50)));
    const other = (await funder.tick()).flatMap((r) => (r.outcome === "started" ? [r.opId] : []));
    expect(other).toHaveLength(1);
    await step(other[0]!);
    expect(eth.labels()).toEqual(["approve", "approve"]);
  });
});

describe("an approval whose allowance is not there", () => {
  it("is a node behind for a minute, then the truth: the allowance is gone, the transfer ends with nothing deposited and its money owed again", async () => {
    const { id } = await started();
    await step(id);
    eth.confirm(eth.last().hash);
    eth.allowance = 0n;
    expect(await step(id)).toMatchObject({ state: "SOURCE_SUBMITTED", note: "Waiting: the approval is mined but the node does not show the allowance yet" });
    clock.now += 59_000;
    expect((await step(id)).state).toBe("SOURCE_SUBMITTED");
    clock.now += 2_000;
    const ended = await step(id);
    expect(ended.state).toBe("FAILED");
    expect(ended.error).toBe("The approval was mined, but its allowance is gone: something else from this wallet spent or replaced it. Nothing was deposited.");
    expect(eth.labels()).toEqual(["approve"]);
    expect(open().some((c) => c.reservedForLane === "bsc")).toBe(true);
  });
});

describe("two transfers from one wallet", () => {
  /** A deposit in each coin on the Ethereum wallet: two groups owed to BNB Smart Chain, started in one round. */
  async function startedTwo(): Promise<[string, string]> {
    planDeposit(store(), w.eth, depositOf(w.rig.app, w.eth, ethUsdc(), usd(40)));
    planDeposit(store(), w.eth, depositOf(w.rig.app, w.eth, stable("ethereum", "USDT"), usd(50)));
    const started = (await funder.tick()).flatMap((r) => (r.outcome === "started" ? [r.opId] : []));
    expect(started).toHaveLength(2);
    return started as [string, string];
  }
  const unmined = () => eth.signed.filter((s) => !eth.statuses.has(s.signed.hash));
  const HELD = /^Waiting: the approve of another transfer from this wallet is not mined yet$/;

  it("never have two transactions in flight: the second signs only once the first one's is mined", async () => {
    const [a, b] = await startedTwo();
    await step(a);
    expect((await step(b)).note).toMatch(HELD);
    expect(op(b)).toMatchObject({ state: "APPROVED", sourceTxs: [] });
    for (let turn = 0; turn < 30 && !(op(a).state === "BRIDGE_PENDING" && op(b).state === "BRIDGE_PENDING"); turn++) {
      await step(a);
      await step(b);
      expect(unmined().length).toBeLessThanOrEqual(1);
      if (turn % 2) for (const s of unmined()) eth.confirm(s.signed.hash);
    }
    expect([op(a).state, op(b).state]).toEqual(["BRIDGE_PENDING", "BRIDGE_PENDING"]);
    expect(eth.labels().sort()).toEqual(["approve", "approve", "deposit", "deposit"]);
  });

  it("waits the same after a restart: what holds the wallet is read from the stored transactions", async () => {
    const [a, b] = await startedTwo();
    await step(a);
    engine = makeEngine();
    expect((await step(b)).note).toMatch(HELD);
    expect(eth.signed).toHaveLength(1);
    eth.confirm(eth.last().hash);
    await step(a);
    if (unmined().length === 0) await step(b);
    expect(unmined()).toHaveLength(1);
  });

  it("a transaction stuck for half an hour holds the wallet: the other transfer waits, ends unsigned, and no new one is started until it is mined", async () => {
    const [a, b] = await startedTwo();
    await step(a);
    await step(b);
    const asked = relay.asked.length;
    // Inside the first minute the funder still starts: the transaction is about to be mined, and the new transfer signs right after it.
    clock.now += 59_000;
    expect(gateNote()).toBeNull();
    clock.now += 31 * 60_000;
    expect((await step(a)).note).toMatch(/^The approve is not mined after 30 minutes/);
    // Its quote is long stale: nothing was signed for it, so it ends and its money is owed again.
    expect(await step(b)).toMatchObject({ state: "FAILED", error: expect.stringMatching(/^Not started in time \(Waiting: the approve of another transfer/) });
    expect(eth.signed).toHaveLength(1);
    for (let round = 0; round < 3; round++) {
      expect(await funder.tick()).toMatchObject([
        { outcome: "waiting", reason: expect.stringMatching(/^Waits for the approve of an earlier transfer from this wallet to be mined/) },
      ]);
      clock.now += 30_000;
    }
    expect(relay.asked).toHaveLength(asked);
    expect(gateNote()).toMatchObject({ code: "other" });
    // Mined at last: the wallet is free, and the money that waited moves.
    eth.confirm(eth.last().hash);
    await step(a);
    await step(a);
    expect(op(a).state).toBe("FAILED"); // its own quote grew old meanwhile; only the approval was mined
    expect((await funder.tick()).map((r) => r.outcome)).toEqual(["started", "started"]);
  });

  it("does not hold a wallet whose transactions carry no nonce (Solana): both sign side by side", async () => {
    const driver = eth.driver.bind(eth);
    eth.driver = () => {
      const d = driver();
      return { ...d, sign: async (...args: Parameters<ChainDriver["sign"]>) => ({ ...(await d.sign(...args)), validity: { lastValidHeight: "1" } }) };
    };
    engine = makeEngine();
    const [a, b] = await startedTwo();
    await step(a);
    await step(b);
    expect(unmined()).toHaveLength(2);
    clock.now += 31 * 60_000;
    expect(gateNote()).toBeNull();
  });

  /** Why the funder would not start a group of the Ethereum wallet right now, if the wallet's nonce is what holds it. */
  function gateNote(): { code: string } | null {
    const s = store().getStrategy(w.strategy.id)!;
    const group = { key: "probe", walletId: w.eth.id, asset: ethUsdc(), toChain: "bsc" as const, simulated: false, credits: [], amount: usd(20) };
    const gate = gateOf({ store: store(), chains: w.rig.app.chains, config, vault }, s, store().lanesOf(s), group, null, clock.now);
    return gate.open || !/earlier transfer from this wallet/.test(gate.note.reason) ? null : gate.note.wait;
  }
});

describe("a refund Relay's order names on the destination chain", () => {
  it("lands on the destination wallet in its coin, and is credited there as money the strategy has", async () => {
    const { id } = await started();
    await toPending(id);
    relay.answer(op(id).plan.lane!.quote.requestId, "refund", [REFUND]);
    expect((await step(id)).state).toBe("BRIDGE_PENDING"); // nothing has landed yet
    const back = depositOf(w.rig.app, w.bsc, op(id).destAsset, 15n * 10n ** 18n, relayPaid(REFUND));
    expect((await step(id)).state).toBe("DESTINATION_RECEIVED");
    expect((await step(id)).state).toBe("SETTLED");
    const credit = credits().filter((c) => c.transferred_from === id);
    expect(credit).toHaveLength(1);
    expect(credit[0]).toMatchObject({ wallet_id: w.bsc.id, amount: back.amount, reserved_for_lane: null, simulated: 0 });
    expect(store().getDeposit(back.id)).toMatchObject({ status: "ignored", note: `lane:${id}` });
  });

  it("is not taken for more than the transfer could have paid", async () => {
    const { id } = await started();
    await toPending(id);
    relay.answer(op(id).plan.lane!.quote.requestId, "refund", [REFUND]);
    depositOf(w.rig.app, w.bsc, op(id).destAsset, 1_000n * 10n ** 18n, { txHash: REFUND, status: "pending", note: "lane:held" });
    expect((await step(id)).state).toBe("RECOVERY_REQUIRED");
    expect(credits().filter((c) => c.transferred_from === id)).toHaveLength(0);
  });
});

describe("a payment Relay names that may be the owner's own deposit", () => {
  const taken = (id: string) => credits().filter((c) => c.transferred_from === id);
  type Case = [string, "success" | "refund", "eth" | "bsc", (o: BridgeOpRow) => bigint, Record<string, unknown>, RegExp];
  const cases: Case[] = [
    [
      "as the refund, from someone else",
      "refund",
      "eth",
      (o) => BigInt(o.amount),
      { fromAddress: "0x00000000000000000000000000000000000000aa" },
      /not by Relay/,
    ],
    [
      "as the fill, from someone else",
      "success",
      "bsc",
      (o) => BigInt(o.plan.lane!.quote.outAmount),
      { fromAddress: "0x00000000000000000000000000000000000000aa" },
      /not by Relay/,
    ],
    [
      "as the fill, from a sender the scan couldn't tell",
      "success",
      "bsc",
      (o) => BigInt(o.plan.lane!.quote.outAmount),
      { fromAddress: null },
      /paid by unknown, not by Relay/,
    ],
    [
      "as the fill, from before the transfer's deposit",
      "success",
      "bsc",
      (o) => BigInt(o.plan.lane!.quote.outAmount),
      { blockTime: T0 - 3_600_000 },
      /not paid after/,
    ],
    ["as the fill, at a time nobody knows", "success", "bsc", (o) => BigInt(o.plan.lane!.quote.outAmount), { blockTime: null }, /not paid after/],
    ["as a refund of a third", "refund", "eth", (o) => BigInt(o.amount) / 3n, {}, /far less/],
  ];
  for (const [name, status, on, amount, over, why] of cases)
    it(`is not taken ${name}: it stays in sight, unspent, and the owner is asked`, async () => {
      const { id } = await started();
      await toPending(id);
      const hash = status === "refund" ? REFUND : FILL;
      relay.answer(op(id).plan.lane!.quote.requestId, status, [hash]);
      const own = depositOf(w.rig.app, w[on], on === "eth" ? op(id).sourceAsset : op(id).destAsset, amount(op(id)), { ...relayPaid(hash), ...over });
      expect(await step(id)).toMatchObject({ state: "RECOVERY_REQUIRED", error: expect.stringMatching(why) });
      expect(taken(id)).toHaveLength(0);
      expect(store().getDeposit(own.id)).toMatchObject({ status: "pending", note: "lane:held" });
      const feed = await w.rig.call<unknown>("GET", "/api/activity/feed?type=all");
      expect(JSON.stringify(feed.body)).toContain(own.id);
    });

  it("in the same transaction as the fill is still a deposit: only the fill itself is the transfer's", async () => {
    const { id } = await started();
    await toPending(id);
    relay.answer(op(id).plan.lane!.quote.requestId, "success", [FILL]);
    const own = depositOf(w.rig.app, w.bsc, op(id).destAsset, 7n * 10n ** 18n, {
      ...relayPaid(FILL),
      logIndex: 5,
      fromAddress: "0x00000000000000000000000000000000000000aa",
      blockTime: Date.now(), // seen when it arrived: the rig's clock stands in the past
    });
    const paid = fill(op(id));
    await step(id);
    expect((await step(id)).state).toBe("SETTLED");
    expect(taken(id).map((c) => c.amount)).toEqual([paid.amount]);
    expect(store().getDeposit(paid.id)?.status).toBe("ignored");
    expect(store().getDeposit(own.id)?.status).toBe("confirmed");
    expect(store().hasDepositCredit(own.id, w.strategy.id)).toBe(true);
  });
});

describe("a lane transfer that fails", () => {
  const credited = (id: string) => credits().filter((c) => c.batch_id === `lane:${id}`).length;

  it("gives its credits back when the quote no longer passes the owner's limit right before the signature", async () => {
    const { id } = await started();
    expect(credited(id)).toBe(1);
    store().updateSettings({ crossChain: { ...store().getSettings().crossChain, maxBridgeFeePct: 0.001 } });
    // A changed limit needs the owner's approval again (ADR 0005); given, the quote is checked against the new limit.
    approveLanes(store(), w.strategy.id);
    const failed = await step(id);
    expect(failed.state).toBe("FAILED");
    expect(failed.error).toMatch(/fee_over_limit.*Nothing was deposited/);
    expect(eth.signed).toHaveLength(0);
    expect(credited(id)).toBe(0);
    expect(
      open()
        .filter((c) => c.reservedForLane === "bsc")
        .map((c) => c.amount),
    ).toEqual([usd(16).toString()]);
  });

  it("is refused when the order is about to expire, and a bent quote is refused: nothing signed, credits back", async () => {
    relay.options = { ttlSec: 120 };
    const { id } = await started();
    clock.now += 90_000;
    expect((await step(id)).error).toMatch(/expired/);
    expect(eth.signed).toHaveLength(0);
    expect(credited(id)).toBe(0);

    relay.options = {};
    const bent = await started(40);
    const plan = JSON.parse(String((store().db.prepare("SELECT plan FROM bridge_ops WHERE id = ?").get(bent.id) as { plan: string }).plan));
    plan.lane.quote.raw.details.recipient = "0x00000000000000000000000000000000DeaDBeef";
    store().db.prepare("UPDATE bridge_ops SET plan = ? WHERE id = ?").run(JSON.stringify(plan), bent.id);
    const refused = await step(bent.id);
    expect(refused.state).toBe("FAILED");
    expect(refused.error).toMatch(/wallet_mismatch/);
    expect(eth.signed).toHaveLength(0);
    expect(credited(bent.id)).toBe(0);
  });

  it("is refused when its recipient or wallets are not the strategy's own lanes", async () => {
    const { id } = await started();
    store().db.prepare("UPDATE bridge_ops SET recipient = '0x00000000000000000000000000000000DeaDBeef' WHERE id = ?").run(id);
    const refused = await step(id);
    expect(refused.state).toBe("FAILED");
    expect(refused.error).toMatch(/recipient is not its destination wallet/);
    expect(eth.signed).toHaveLength(0);
  });

  it("is refused when its amount is not the sum of the credits it consumed", async () => {
    const { id } = await started();
    store().db.prepare("UPDATE bridge_ops SET amount = ? WHERE id = ?").run(usd(17).toString(), id);
    const refused = await step(id);
    expect(refused.state).toBe("FAILED");
    expect(refused.error).toMatch(/sum of the credits/);
    expect(credited(id)).toBe(0);
  });

  it("says what it waited for when it was not started in time", async () => {
    const { id } = await started();
    store().db.prepare("UPDATE bridge_ops SET note = 'Waiting for ETH on the source wallet to pay network fees' WHERE id = ?").run(id);
    clock.now += 11 * 60_000;
    expect((await step(id)).error).toBe("Not started in time (Waiting for ETH on the source wallet to pay network fees); nothing was sent");
  });

  it("is dropped when it was not started in time (its quote is stale), and the credits go back", async () => {
    const { id } = await started();
    clock.now += 11 * 60_000;
    const dropped = await step(id);
    expect(dropped.state).toBe("FAILED");
    expect(dropped.error).toMatch(/Not started in time/);
    expect(credited(id)).toBe(0);
  });

  it("gives its credits back when the owner cancels it before anything is sent", async () => {
    const { id } = await started();
    expect(engine.cancel(id, "owner").state).toBe("FAILED");
    expect(credited(id)).toBe(0);
    expect(open().some((c) => c.reservedForLane === "bsc")).toBe(true);
  });

  it("gives its credits back when the deposit reverts on chain", async () => {
    const { id } = await started();
    await step(id);
    eth.confirm(eth.last().hash);
    await step(id);
    await step(id); // deposit signed
    eth.statuses.set(eth.last().hash, { state: "failed", fee: 10n, error: "reverted" });
    const failed = await step(id);
    expect(failed.state).toBe("FAILED");
    expect(failed.sourceTxs.at(-1)).toMatchObject({ state: "failed", fee: "10" });
    expect(credited(id)).toBe(0);
  });

  it("is never signed again after a revert, whether the crash came before the end was stored or an older version left it half stored", async () => {
    const { id } = await started();
    await step(id);
    eth.confirm(eth.last().hash);
    await step(id);
    await step(id); // deposit signed
    eth.statuses.set(eth.last().hash, { state: "failed", fee: 10n, error: "reverted" });
    store().db.exec("CREATE TRIGGER crash BEFORE UPDATE OF state ON bridge_ops WHEN NEW.state = 'FAILED' BEGIN SELECT RAISE(ABORT, 'crash'); END");
    await step(id);
    expect(op(id)).toMatchObject({ state: "SOURCE_SUBMITTED" });
    expect(op(id).sourceTxs.at(-1)?.state).toBe("submitted"); // all of it or nothing
    store().db.exec("DROP TRIGGER crash");
    const half = op(id).sourceTxs.map((t) => (t.label === "deposit" ? { ...t, state: "failed" } : t));
    store().db.prepare("UPDATE bridge_ops SET source_txs = ? WHERE id = ?").run(JSON.stringify(half), id);
    expect(await step(id)).toMatchObject({ state: "FAILED", error: expect.stringMatching(/reverted on chain/) });
    expect(eth.labels()).toEqual(["approve", "deposit"]);
    expect(credited(id)).toBe(0);
  });
});

describe("a transaction the network doesn't mine", () => {
  it("is told to the owner with what to do; it, its money and its wallet stay held", async () => {
    const { id } = await started();
    await step(id);
    eth.confirm(eth.last().hash);
    await step(id);
    await step(id); // deposit signed and sent
    clock.now += 29 * 60_000;
    expect((await step(id)).note).not.toMatch(/not mined/);
    expect(stuckOperations(store(), clock.now, { vaultUnlocked: true })).toEqual([]);
    clock.now += 2 * 60_000;
    expect(await step(id)).toMatchObject({
      state: "SOURCE_SUBMITTED",
      note: expect.stringMatching(/deposit is not mined after 30 minutes.*with nonce 1 and a higher fee/),
    });
    expect(stuckOperations(store(), clock.now, { vaultUnlocked: true })).toMatchObject([
      { id, action: "open_transfer", detail: expect.stringMatching(/not mined/) },
    ]);
    expect(engine.walletsHeld()).toContain(w.eth.id);
    expect(eth.labels()).toEqual(["approve", "deposit"]);
    expect(credits().filter((c) => c.batch_id === `lane:${id}`)).toHaveLength(1);
  });
});

describe("a deposit that was signed but held back", () => {
  /** The approval is mined, the deposit signed, and the emergency stop goes on while the key is in use: stored, not sent. */
  async function heldBack(): Promise<{ id: string; hash: string }> {
    const { id } = await started();
    await step(id);
    eth.confirm(eth.last().hash);
    eth.afterSign = () => store().updateSettings({ killSwitch: true });
    await step(id);
    eth.afterSign = null;
    expect(eth.labels()).toEqual(["approve", "deposit"]);
    const hash = eth.last().hash;
    expect(eth.sent).not.toContain(hash);
    store().updateSettings({ killSwitch: false });
    return { id, hash };
  }

  it("is sent once the stop is off, while its order is good", async () => {
    const { id, hash } = await heldBack();
    expect((await step(id)).state).toBe("SOURCE_SUBMITTED");
    expect(eth.sent).toContain(hash);
  });

  it("is never sent after its Relay order has expired: it never left, so the transfer ends and the credits go back", async () => {
    const { id, hash } = await heldBack();
    clock.now += 3_600_000; // the order's own deadline
    const failed = await step(id);
    expect(failed.state).toBe("FAILED");
    expect(failed.error).toMatch(/never sent/);
    expect(eth.sent).not.toContain(hash);
    expect(credits().filter((c) => c.batch_id === `lane:${id}`)).toHaveLength(0);
    expect(
      store()
        .openCredits(w.strategy.id)
        .some((c) => c.reservedForLane === "bsc"),
    ).toBe(true);
  });

  it("is never sent once its source wallet is disabled: the transfer ends, its nonce is free, and the credits go back", async () => {
    const { id, hash } = await heldBack();
    store().updateWallet(op(id).sourceWalletId, { enabled: false });
    const failed = await step(id);
    expect(failed).toMatchObject({ state: "FAILED", error: "The source wallet was disabled before the deposit was sent. Nothing was deposited." });
    expect(failed.sourceTxs.at(-1)).toMatchObject({ state: "expired" });
    expect(eth.sent).not.toContain(hash);
    expect(credits().filter((c) => c.batch_id === `lane:${id}`)).toHaveLength(0);
  });

  it("disabling the source wallet before anything is signed: the transfer waits unsigned, and goes on once it is enabled", async () => {
    const { id } = await started();
    store().updateWallet(op(id).sourceWalletId, { enabled: false });
    expect((await step(id)).note).toBe("Waiting: the source wallet is disabled");
    expect(eth.signed).toEqual([]);
    store().updateWallet(op(id).sourceWalletId, { enabled: true });
    await step(id);
    expect(eth.labels()).toEqual(["approve"]);
  });

  it("disabling the source wallet while the key is in use: what was signed is not sent", async () => {
    const { id } = await started();
    eth.afterSign = () => store().updateWallet(op(id).sourceWalletId, { enabled: false });
    expect((await step(id)).state).toBe("FAILED");
    expect(eth.labels()).toEqual(["approve"]);
    expect(eth.sent).toEqual([]);
  });

  it("one whose first send failed is sent again though its wallet was disabled since: a node may hold it", async () => {
    const { id } = await started();
    await step(id);
    eth.confirm(eth.last().hash);
    eth.broadcastError = new Error("node unreachable");
    await step(id);
    eth.broadcastError = null;
    const { hash } = eth.last();
    expect(op(id).sourceTxs.at(-1)).toMatchObject({ label: "deposit", state: "signed", sentAt: expect.any(Number) });
    store().updateWallet(op(id).sourceWalletId, { enabled: false });
    const sends = eth.sent.filter((h) => h === hash).length;
    clock.now += 60_000;
    expect((await step(id)).sourceTxs.at(-1)).toMatchObject({ state: "submitted", signed: { hash } });
    expect(eth.sent.filter((h) => h === hash).length).toBe(sends + 1);
  });

  it("one whose send was tried is followed and sent again though its wallet was disabled since", async () => {
    const { id } = await started();
    await step(id);
    store().updateWallet(op(id).sourceWalletId, { enabled: false });
    eth.confirm(eth.last().hash);
    expect((await step(id)).sourceTxs).toMatchObject([{ label: "approve", state: "confirmed" }]);
    expect(op(id).state).toBe("SOURCE_SUBMITTED");
  });

  it("is left alone when a send was already tried: it may be out there, so it is followed, not dropped", async () => {
    const { id } = await started();
    await step(id);
    eth.confirm(eth.last().hash);
    eth.broadcastError = new Error("node unreachable");
    await step(id); // signed, the first send is tried (and fails): from now on a node may hold it
    eth.broadcastError = null;
    clock.now += 3_600_000;
    expect((await step(id)).state).toBe("SOURCE_SUBMITTED");
  });
});

describe("the owner's switches", () => {
  it("do not start a transfer made earlier while automatic lane transfers are off, and sign nothing", async () => {
    const { id } = await started();
    store().updateSettings({ crossChain: { ...store().getSettings().crossChain, autoLanes: false } });
    const waiting = await step(id);
    expect(waiting.state).toBe("APPROVED");
    expect(waiting.note).toMatch(/automatic lane transfers are off/);
    expect(eth.signed).toHaveLength(0);
    store().updateSettings({ crossChain: { ...store().getSettings().crossChain, autoLanes: true, enabled: false } });
    expect((await step(id)).note).toMatch(/cross-chain execution is off/);
    store().updateSettings({ crossChain: { ...store().getSettings().crossChain, enabled: true }, killSwitch: true });
    expect((await step(id)).note).toMatch(/emergency stop/);
    expect(eth.signed).toHaveLength(0);
  });

  it("end a transfer whose approval is mined and whose deposit was never signed, once its order expires while a switch is off: credits back", async () => {
    const { id } = await started();
    await step(id);
    eth.confirm(eth.last().hash);
    store().updateSettings({ crossChain: { ...store().getSettings().crossChain, autoLanes: false } });
    expect((await step(id)).state).toBe("SOURCE_SUBMITTED"); // waits while its order is good: the owner may turn it back on
    clock.now += 3_600_000;
    const failed = await step(id);
    expect(failed.state).toBe("FAILED");
    expect(failed.error).toMatch(/nothing was deposited/);
    expect(eth.labels()).toEqual(["approve"]);
    expect(credits().filter((c) => c.batch_id === `lane:${id}`)).toHaveLength(0);
  });

  it("drop a deposit signed and held back once its order expires, even while the stop is still on", async () => {
    const { id } = await started();
    await step(id);
    eth.confirm(eth.last().hash);
    eth.afterSign = () => store().updateSettings({ killSwitch: true });
    await step(id);
    eth.afterSign = null;
    const hash = eth.last().hash;
    clock.now += 3_600_000;
    const failed = await step(id);
    expect(failed.state).toBe("FAILED");
    expect(failed.error).toMatch(/never sent/);
    expect(eth.sent).not.toContain(hash);
  });

  it("sign nothing for a strategy that was closed after its transfer was approved", async () => {
    const { id } = await started();
    store().setStrategyLifecycle(w.strategy.id, "closing");
    const waiting = await step(id);
    expect(waiting.note).toMatch(/strategy is not active/);
    expect(eth.signed).toHaveLength(0);
  });

  it("let a transfer already under way finish when automatic lane transfers are turned off (it only needs live, the stop off and the vault)", async () => {
    const { id } = await started();
    await toPending(id);
    store().updateSettings({ crossChain: { ...store().getSettings().crossChain, autoLanes: false } });
    relay.answer(op(id).plan.lane!.quote.requestId, "success", [FILL]);
    fill(op(id));
    expect((await step(id)).state).toBe("DESTINATION_RECEIVED");
    expect((await step(id)).state).toBe("SETTLED");
  });
});

describe("deposits while a transfer is under way", () => {
  const scanning = (deposits: { txHash: string; asset: string; amount: bigint; timestamp?: number }[]) =>
    ({
      kind: "evm",
      getSafeHeight: async () => 100n,
      setWatchedTokens: () => undefined,
      scanDeposits: async () => ({
        deposits: deposits.map((d, i) => ({ timestamp: Date.now(), ...d, logIndex: i, from: SOLVER, height: 50n })),
        cursor: "100",
        probe: null,
      }),
    }) as unknown as ChainDriver;
  const scan = async (chain: ChainKey, deposits: { txHash: string; asset: string; amount: bigint; timestamp?: number }[]) => {
    vi.spyOn(w.rig.app.chains, "get").mockImplementation(() => scanning(deposits));
    await w.rig.app.monitor.tick(chain);
  };
  const stored = (hash: string) =>
    store().db.prepare("SELECT status, note FROM deposits WHERE tx_hash = ?").get(hash) as { status: string; note: string | null };

  it("are held, not planned, on the wallet and coin the fill may land on; the fill is ignored and the rest released", async () => {
    const { id } = await started();
    await toPending(id);
    const dest = op(id).destAsset;
    const USER = `0x${"a7".repeat(32)}`;
    const OTHER_COIN = `0x${"b8".repeat(32)}`;
    const before = credits().length;
    // The solver's fill, an owner's deposit of the same coin on the same wallet, and one of another coin (bsc USDC, not the destination coin).
    const usdc =
      op(id).destAsset === "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d"
        ? "0x55d398326f99059ff775485246999027b3197955"
        : "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d";
    await scan("bsc", [
      { txHash: FILL, asset: dest, amount: BigInt(op(id).plan.lane!.quote.outAmount) },
      { txHash: USER, asset: dest, amount: 10n * 10n ** 18n },
      { txHash: OTHER_COIN, asset: usdc, amount: 10n * 10n ** 18n },
    ]);
    expect(stored(FILL)).toEqual({ status: "pending", note: "lane:held" });
    expect(stored(USER)).toEqual({ status: "pending", note: "lane:held" });
    expect(stored(OTHER_COIN).status).toBe("confirmed");
    // Only the other coin was planned (4 and 6 of its $10, split over the lanes): the held ones created no credit.
    expect(credits().length - before).toBe(2);

    relay.answer(op(id).plan.lane!.quote.requestId, "success", [FILL]);
    expect((await step(id)).state).toBe("DESTINATION_RECEIVED");
    expect((await step(id)).state).toBe("SETTLED");
    expect(stored(FILL)).toEqual({ status: "ignored", note: `lane:${id}` });
    expect(stored(USER)).toEqual({ status: "confirmed", note: null });
    // The owner's own deposit is planned now (split by the lanes), and the fill became exactly one credit.
    expect(credits().length - before).toBe(2 + 2 + 1);
    expect(credits().filter((c) => c.transferred_from === id)).toHaveLength(1);
  });

  it("are held however late they are seen; a late one that was not the transfer's is never invested by itself", async () => {
    const { id } = await started();
    await toPending(id);
    const dest = op(id).destAsset;
    const USER = `0x${"a7".repeat(32)}`;
    const timestamp = Date.now() - 25 * 3_600_000;
    await scan("bsc", [
      { txHash: FILL, asset: dest, amount: BigInt(op(id).plan.lane!.quote.outAmount), timestamp },
      { txHash: USER, asset: dest, amount: 10n * 10n ** 18n, timestamp },
    ]);
    expect(stored(FILL)).toEqual({ status: "pending", note: "lane:held" });
    expect(stored(USER)).toEqual({ status: "pending", note: "lane:held" });
    const before = credits().length;
    store().db.prepare("UPDATE bridge_ops SET state = 'SETTLED' WHERE id = ?").run(id);
    releaseHeldDeposits(store());
    expect(stored(USER)).toEqual({ status: "ignored", note: "Older than the max deposit age when first seen" });
    expect(credits()).toHaveLength(before);
    await scan("bsc", []);
    expect(
      store()
        .listEvents({ limit: 200 })
        .filter((e) => e.type === "deposit.too_old"),
    ).toHaveLength(2);
  });

  it("hold on the source wallet too, where a refund may land, until the transfer ends", async () => {
    const { id } = await started();
    await toPending(id);
    const before = credits().length;
    await scan("ethereum", [{ txHash: REFUND, asset: ethUsdc(), amount: usd(16) }]);
    expect(stored(REFUND)).toEqual({ status: "pending", note: "lane:held" });
    expect(credits().length).toBe(before);
    relay.answer(op(id).plan.lane!.quote.requestId, "refund", [REFUND]);
    expect((await step(id)).state).toBe("SETTLED");
    expect(stored(REFUND).status).toBe("ignored");
  });

  it("an engine that already knows the transaction that paid a transfer ignores its deposit at once", async () => {
    const { id } = await started();
    await toPending(id);
    store().db.prepare("UPDATE bridge_ops SET dest_tx_hash = ? WHERE id = ?").run(FILL.toUpperCase().replace("0X", "0x"), id);
    await scan("bsc", [{ txHash: FILL, asset: op(id).destAsset, amount: usd(1) }]);
    expect(stored(FILL)).toEqual({ status: "ignored", note: `lane:${id}` });
  });

  it("are not held when no transfer is under way", async () => {
    const seen = vi.spyOn(w.rig.app.bridge, "arrivalSeen");
    await scan("bsc", [{ txHash: FILL, asset: "0x55d398326f99059ff775485246999027b3197955", amount: 10n * 10n ** 18n }]);
    expect(stored(FILL).status).toBe("confirmed");
    expect(seen).not.toHaveBeenCalled();
  });

  it("make the transfer that waits on that wallet due at once when one is held, once per scan that found one", async () => {
    const seen = vi.spyOn(w.rig.app.bridge, "arrivalSeen");
    const { id } = await started();
    await toPending(id);
    await step(id); // Relay says pending: looked at again in 2 s
    expect(op(id).nextCheckAt).toBeGreaterThan(clock.now);
    await scan("bsc", [{ txHash: FILL, asset: op(id).destAsset, amount: BigInt(op(id).plan.lane!.quote.outAmount) }]);
    expect(seen).toHaveBeenCalledExactlyOnceWith(w.bsc.id);
    expect(op(id).nextCheckAt).toBe(0);
    // The same deposit read again is known already: nothing is held anew, nobody is woken.
    await scan("bsc", [{ txHash: FILL, asset: op(id).destAsset, amount: BigInt(op(id).plan.lane!.quote.outAmount) }]);
    expect(seen).toHaveBeenCalledTimes(1);
  });
});

describe("a wallet's free money", () => {
  const eth_ = async () => (await walletResiduals(w.rig.app, w.eth)).assets.find((a) => a.asset === ethUsdc())!;
  const bsc_ = async (asset: string) => (await walletResiduals(w.rig.app, w.bsc)).assets.find((a) => a.asset === asset)!;

  it("counts the money of a transfer as its own: not the pot's any more, and not free either, until it has left", async () => {
    const { id } = await started();
    // The credits it consumed no longer claim the $16; the transfer does, so a withdrawal or a manual bridge can't take it.
    const row = await eth_();
    expect(row.claimedByPots).toBe(usd(24).toString());
    expect(row.inFlight).toBe(usd(16).toString());
    expect(BigInt(row.free)).toBe(BigInt(row.balance) - usd(24) - usd(16));
    await toPending(id);
    expect((await eth_()).inFlight).toBe("0"); // the deposit is mined: the balance already shows it gone
    // On the destination wallet the fill is claimed from the moment it may land until it is credited.
    expect((await bsc_(op(id).destAsset)).inFlight).toBe(op(id).plan.lane!.quote.minOut);
    relay.answer(op(id).plan.lane!.quote.requestId, "success", [FILL]);
    fill(op(id));
    await step(id);
    await step(id);
    expect((await bsc_(op(id).destAsset)).inFlight).toBe("0");
  });

  it("does not offer a deposit held for a transfer as free money: nobody has planned it yet", async () => {
    const { id } = await started();
    await toPending(id);
    const before = BigInt((await eth_()).free);
    depositOf(w.rig.app, w.eth, ethUsdc(), usd(7), { status: "pending", note: "lane:held" });
    const row = await eth_();
    expect(row.inFlight).toBe(usd(7).toString());
    expect(BigInt(row.free)).toBe(before - usd(7));
    // A funding of the strategy (or a one-time run) reads the same books.
    vi.spyOn(w.rig.app.catalog, "symbol").mockResolvedValue("USDC");
    vi.spyOn(w.rig.app.catalog, "decimals").mockResolvedValue(6);
    const funding = await fundingSources(w.rig.app, w.rig.app.store.getStrategy(w.strategy.id)!);
    expect(funding.find((f) => f.asset === ethUsdc())?.reserved).toBe((BigInt(usd(24)) + usd(7)).toString());
  });

  it("still counts the money of a transfer that waits for the owner, on both wallets", async () => {
    const { id } = await started();
    await toPending(id);
    store().db.prepare("UPDATE bridge_ops SET state = 'RECOVERY_REQUIRED', resume_state = 'BRIDGE_PENDING' WHERE id = ?").run(id);
    expect((await eth_()).inFlight).toBe(usd(16).toString());
    expect((await bsc_(op(id).destAsset)).inFlight).toBe(op(id).plan.lane!.quote.minOut);
  });
});

describe("the owner settles a transfer that asked for recovery", () => {
  /** A transfer that stopped for the owner, with its deposit signed and Relay's word that it failed. */
  async function stopped(): Promise<string> {
    const { id } = await started();
    await toPending(id);
    relay.answer(op(id).plan.lane!.quote.requestId, "failure");
    expect((await step(id)).state).toBe("RECOVERY_REQUIRED");
    return id;
  }
  const out = (id: string) => BigInt(op(id).plan.lane!.quote.outAmount);
  const held = (wallet: typeof w.eth, asset: string, amount: bigint, txHash: string) =>
    depositOf(w.rig.app, wallet, asset, amount, { txHash, status: "pending", note: "lane:held" });
  const USER = `0x${"a7".repeat(32)}`;
  const resolve = (id: string, input: Parameters<BridgeEngine["resolveLane"]>[1]) => engine.resolveLane(id, input, "owner");

  it("credits a fill the owner names on the destination wallet, once, and releases what was held", async () => {
    const id = await stopped();
    const paid = held(w.bsc, op(id).destAsset, out(id), FILL);
    const other = held(w.bsc, op(id).destAsset, 10n * 10n ** 18n, USER);
    const settled = resolve(id, { confirm: true, outcome: "arrived", amount: paid.amount, txHash: FILL });
    expect(settled).toMatchObject({ state: "SETTLED", receivedAmount: paid.amount, destTxHash: FILL });
    expect(credits().filter((c) => c.transferred_from === id)).toEqual([
      expect.objectContaining({ wallet_id: w.bsc.id, amount: paid.amount, reserved_for_lane: null }),
    ]);
    expect(store().getDeposit(paid.id)).toMatchObject({ status: "ignored", note: `lane:${id}` });
    expect(store().getDeposit(other.id)).toMatchObject({ status: "confirmed", note: null });
    // It is over: nothing more to credit, and nothing holds the wallet.
    expect(() => resolve(id, { confirm: true, outcome: "arrived", amount: paid.amount, txHash: FILL })).toThrow(BridgeError);
    expect(credits().filter((c) => c.transferred_from === id)).toHaveLength(1);
    expect((await step(id)).state).toBe("DELIVERED");
  });

  it("credits a refund the owner names on the source wallet, owed to the destination lane again", async () => {
    const id = await stopped();
    const back = held(w.eth, ethUsdc(), usd(16), REFUND);
    expect(resolve(id, { confirm: true, outcome: "refunded", amount: back.amount, txHash: REFUND })).toMatchObject({ state: "SETTLED" });
    expect(credits().filter((c) => c.transferred_from === id)).toEqual([
      expect.objectContaining({ wallet_id: w.eth.id, asset: ethUsdc(), amount: back.amount, reserved_for_lane: "bsc" }),
    ]);
  });

  it("wakes who spends an arrival and who moves a refund again: the app's own engine, over the API", async () => {
    const funded = vi.spyOn(w.rig.app.laneFunder, "wake");
    const planned = vi.spyOn(w.rig.app.scheduler, "wake");
    const id = await stopped();
    const back = held(w.eth, ethUsdc(), usd(16), REFUND);
    const body = { confirm: true, outcome: "refunded", amount: back.amount, txHash: REFUND };
    expect(await w.rig.call("POST", `/api/crosschain/bridges/${id}/resolve`, body)).toMatchObject({ status: 200 });
    expect(funded).toHaveBeenCalledTimes(1);
    expect(planned).toHaveBeenCalledTimes(1);
  });

  it("writes the money off when the owner says it is lost: no credit, and the deposits held for it are released", async () => {
    const id = await stopped();
    const other = held(w.bsc, op(id).destAsset, 10n * 10n ** 18n, USER);
    const before = credits().length;
    expect(resolve(id, { confirm: true, outcome: "lost" })).toMatchObject({ state: "SETTLED" });
    expect(credits().filter((c) => c.transferred_from === id)).toHaveLength(0);
    expect(store().getDeposit(other.id)).toMatchObject({ status: "confirmed" });
    expect(credits().length).toBeGreaterThan(before); // the released deposit was planned
    // What was consumed for it stays consumed: that money is gone.
    expect(credits().filter((c) => c.batch_id === `lane:${id}`)).toHaveLength(1);
  });

  it("holds the owner to what the wallet shows: the deposit must be held, the amount its own, within what the transfer can pay", async () => {
    const id = await stopped();
    const bad = (input: Parameters<BridgeEngine["resolveLane"]>[1], code: string) => {
      expect(() => resolve(id, input)).toThrow(expect.objectContaining({ code }));
      expect(op(id).state).toBe("RECOVERY_REQUIRED");
    };
    bad({ confirm: true, outcome: "arrived", amount: "1", txHash: FILL }, "no_deposit");
    bad({ confirm: true, outcome: "arrived" }, "bad_request");
    const paid = held(w.bsc, op(id).destAsset, out(id), FILL);
    bad({ confirm: true, outcome: "arrived", amount: (BigInt(paid.amount) - 1n).toString(), txHash: FILL }, "amount_mismatch");
    const huge = held(w.bsc, op(id).destAsset, out(id) * 2n, USER);
    bad({ confirm: true, outcome: "arrived", amount: huge.amount, txHash: USER }, "over_limit");
    const bigRefund = held(w.eth, ethUsdc(), usd(17), REFUND);
    bad({ confirm: true, outcome: "refunded", amount: bigRefund.amount, txHash: REFUND }, "over_limit");
    // An arrival on the wrong wallet is not a deposit of that wallet.
    bad({ confirm: true, outcome: "refunded", amount: paid.amount, txHash: FILL }, "no_deposit");
    expect(credits().filter((c) => c.transferred_from === id)).toHaveLength(0);
  });

  it("is only for a lane transfer that is waiting for the owner", async () => {
    const { id } = await started();
    expect(() => resolve(id, { confirm: true, outcome: "lost" })).toThrow(expect.objectContaining({ code: "bad_state" }));
    expect(op(id).state).toBe("APPROVED");
  });

  it("is the owner's alone over the API", async () => {
    const id = await stopped();
    const body = { confirm: true, outcome: "lost" };
    const key = await w.rig.call<{ secret: string }>("POST", "/api/api-keys", { name: "agent", scope: "admin" });
    const denied = await w.rig.server.inject({
      method: "POST",
      url: `/api/crosschain/bridges/${id}/resolve`,
      payload: body,
      headers: { authorization: `Bearer ${key.body.secret}` },
    });
    expect(denied.statusCode).toBe(403);
    expect(op(id).state).toBe("RECOVERY_REQUIRED");
    expect((await w.rig.call("POST", `/api/crosschain/bridges/${id}/resolve`, { confirm: true, outcome: "bogus" })).status).toBe(400);
    const done = await w.rig.call<{ state: string }>("POST", `/api/crosschain/bridges/${id}/resolve`, body);
    expect(done).toMatchObject({ status: 200, body: { state: "SETTLED" } });
  });
});

describe("the books of a lane transfer", () => {
  const books = () => reconcileStrategy(store(), w.strategy.id)!;
  const line = (asset: string) => books().assets.find((a) => a.asset === asset);

  it("agree at every step: the money that left is moved out, what arrived is moved in, and neither is a deposit", async () => {
    const { id, amount, destAsset } = await started();
    expect(books().balanced).toBe(true);
    expect(line(ethUsdc())).toMatchObject({ deposited: usd(40).toString(), movedOut: amount, unexplained: "0" });
    await toPending(id);
    expect(books().balanced).toBe(true);
    relay.answer(op(id).plan.lane!.quote.requestId, "success", [FILL]);
    const paid = fill(op(id));
    await step(id);
    await step(id);
    expect(op(id).state).toBe("SETTLED");
    expect(books().balanced).toBe(true);
    expect(line(destAsset)).toMatchObject({ deposited: "0", movedIn: paid.amount, available: paid.amount, unexplained: "0" });
  });

  it("don't agree when a transfer ended and its money came back nowhere", async () => {
    const { id, amount, destAsset } = await started();
    // Written past the state machine on purpose: a FAILED transfer opens its credits again in the same write.
    const state = (v: string, received: string | null) =>
      store().db.prepare("UPDATE bridge_ops SET state = ?, received_amount = ? WHERE id = ?").run(v, received, id);
    state("FAILED", null);
    expect(books().balanced).toBe(false);
    expect(line(ethUsdc())).toMatchObject({ movedOut: "0", unexplained: amount });
    // Settled with an amount received, and no credit for it.
    state("SETTLED", amount);
    expect(line(ethUsdc())).toMatchObject({ unexplained: amount });
    expect(line(destAsset)).toBeUndefined();
    // Settled as lost by the owner: it left, and nothing is expected back.
    state("SETTLED", null);
    expect(books().balanced).toBe(true);
  });

  it("claim on each wallet only what is there: one asset of two lanes is never added up on one of them", async () => {
    // Both chains' coin has the same asset name; the balance of a wallet covers its own lane's claim only.
    store().addCredit({ strategyId: w.strategy.id, walletId: w.eth.id, depositId: null, asset: "native", amount: "5" });
    store().addCredit({ strategyId: w.strategy.id, walletId: w.bsc.id, depositId: null, asset: "native", amount: "7" });
    const report = await reconcile(store(), w.rig.app.chains);
    expect(report.wallets.filter((c) => c.asset === "native").map((c) => [c.walletId, c.claimed])).toEqual(
      expect.arrayContaining([
        [w.eth.id, "5"],
        [w.bsc.id, "7"],
      ]),
    );
  });
});

describe("a lane deposit that looks expired", () => {
  /** The deposit is sent, and every node says it expired, three times. */
  async function expiredDeposit(): Promise<string> {
    const { id } = await started();
    await step(id);
    eth.confirm(eth.last().hash);
    await step(id);
    await step(id);
    expect(eth.labels()).toEqual(["approve", "deposit"]);
    eth.statuses.set(eth.last().hash, { state: "expired" });
    for (let i = 0; i < 3; i++) {
      await step(id);
      clock.now += 20_000;
    }
    return id;
  }
  const reserved = () => open().filter((c) => c.reservedForLane === "bsc").length;

  it("keeps its credits without a proof, and is never signed again: it waits for the owner", async () => {
    const id = await expiredDeposit();
    expect(op(id)).toMatchObject({ state: "RECOVERY_REQUIRED", resumeState: "SOURCE_SUBMITTED" });
    expect(reserved()).toBe(0);
    engine.resume(id, "owner");
    for (let i = 0; i < 3; i++) {
      await step(id);
      clock.now += 20_000;
    }
    expect(op(id).state).toBe("RECOVERY_REQUIRED");
    expect(eth.labels()).toEqual(["approve", "deposit"]);
    // The owner looked it up and it isn't there: the pot gets its credits back. (Undone here, to go on below.)
    store().db.exec("SAVEPOINT owner");
    expect(engine.resolveLane(id, { confirm: true, outcome: "not_sent" }, "owner").state).toBe("FAILED");
    expect(reserved()).toBe(1);
    store().db.exec("ROLLBACK TO owner; RELEASE owner");
    // It had landed after all: read again, the transfer goes on.
    eth.confirm(eth.last().hash);
    engine.resume(id, "owner");
    await step(id);
    expect(op(id).state).toBe("SOURCE_CONFIRMED");
    expect(() => engine.resolveLane(id, { confirm: true, outcome: "not_sent" }, "owner")).toThrow();
  });

  it("gives its credits back when another mined transaction of the wallet took its nonce", async () => {
    const id = await expiredDeposit();
    const nonce = eth.last().validity.nonce!;
    const other = store().insertExecution({
      kind: "withdraw",
      mode: "live",
      status: "pending",
      chain: "ethereum",
      walletId: w.eth.id,
      depositId: null,
      strategyId: null,
      parentId: null,
      assetIn: ethUsdc(),
      assetOut: null,
      amountIn: "1",
      toAddress: null,
    })!;
    store().updateExecution(other.id, {
      status: "confirmed",
      txs: [{ label: "transfer", signed: { hash: "0xother", raw: "0x", validity: { nonce } }, state: "confirmed" }],
    });
    // The node is asked about it again: stored as mined is not enough.
    eth.statuses.set("0xother", { state: "confirmed", fee: 1n, height: 90n, amountOut: null });
    const log = vi.spyOn(w.rig.app.bus, "log");
    const onNeverLanded = vi.fn();
    engine = makeEngine({ onNeverLanded });
    engine.resume(id, "the engine");
    for (let i = 0; i < 3; i++) {
      await step(id);
      clock.now += 20_000;
    }
    expect(op(id).state).toBe("FAILED");
    expect(reserved()).toBe(1);
    // Its money is owed again and nothing was lost: the funder is woken instead of waiting for its tick, and it is no error.
    expect(onNeverLanded).toHaveBeenCalledTimes(1);
    expect(log.mock.calls.filter((c) => c[1] === "bridge.state" && c[2].endsWith("FAILED")).map((c) => c[0])).toEqual(["warn"]);
    expect(reconcileStrategy(store(), w.strategy.id)!.balanced).toBe(true);
  });

  it("ends when it only has its approval and its order runs out, whatever it was waiting for", async () => {
    const { id } = await started();
    await step(id);
    eth.confirm(eth.last().hash);
    eth.native = 0n; // no gas for the deposit
    await step(id);
    expect(op(id).state).toBe("SOURCE_SUBMITTED");
    clock.now += 2 * 3_600_000;
    await step(id);
    expect(op(id).state).toBe("FAILED");
    expect(reserved()).toBe(1);
  });
});
