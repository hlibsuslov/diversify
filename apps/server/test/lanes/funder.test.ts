import { DEFAULT_CROSS_CHAIN } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listBridgeOps } from "../../src/db/bridge-store.ts";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { groupWaits } from "../../src/engine/lane-waits.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { depositOf, stable } from "./rig.ts";
import { BSC_TOKEN, ETH_TOKEN, FakeRelay, approveLanes, ethUsdc, laneWorld, usd, type LaneWorld } from "./funder-rig.ts";

const T0 = Date.parse("2026-12-18T12:00:00.000Z");

let w: LaneWorld;
let relay: FakeRelay;
let clock: { now: number };
let funder: LaneFunder;
let vault: { unlocked: boolean };

const store = () => w.rig.app.store;
/** The owner changes the cross-chain settings and approves the strategy again under the new policy (ADR 0005). */
const cc = (over: Record<string, unknown>) => {
  store().updateSettings({ crossChain: { ...store().getSettings().crossChain, ...over } });
  approveLanes(store(), w.strategy.id);
};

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
  funder = new LaneFunder({
    store: store(),
    prices: w.rig.app.prices,
    chains: w.rig.app.chains,
    scheduler: w.rig.app.scheduler,
    vault,
    bus: w.rig.app.bus,
    config: { allowLive: true },
    relay,
    now: () => clock.now,
  });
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

  describe("while the destination chain doesn't answer", () => {
    beforeEach(() => void vi.useFakeTimers({ now: T0, toFake: ["Date"] }));
    afterEach(() => void vi.useRealTimers());
    const DOWN = "BNB Smart Chain does not answer right now: nothing is moved there until it does";
    const at = (ms: number) => {
      clock.now = ms;
      vi.setSystemTime(ms);
    };

    it("starts nothing towards it and asks Relay for nothing, says why, and starts once the monitor reads the chain again", async () => {
      deposit(40);
      w.rig.app.chains.reportError("bsc", new Error("fetch failed")); // the monitor's last look at it
      expect(await funder.tick()).toMatchObject([{ outcome: "waiting", reason: DOWN }]);
      expect(relay.asked).toHaveLength(0);
      expect(ops()).toHaveLength(0);
      const [wait] = await groupWaits({ ...funder["deps"] }, store().getStrategy(w.strategy.id)!, clock.now);
      expect(wait!.note).toMatchObject({ reason: DOWN, wait: { code: "other", haveUsd: 16 } });
      at(T0 + 60_000);
      w.rig.app.chains.reportOk("bsc", 1n);
      expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
    });

    it("doesn't hold on a look that has grown old: a monitor that stopped never keeps money where it is", async () => {
      deposit(40);
      w.rig.app.chains.reportError("bsc", new Error("fetch failed"));
      at(T0 + 9 * 60_000);
      expect(relay.asked).toHaveLength(0);
      expect(await funder.tick()).toMatchObject([{ outcome: "waiting", reason: DOWN }]);
      at(T0 + 11 * 60_000);
      expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
    });

    it("the source chain's own trouble, or a chain nobody looked at yet, holds nothing here", async () => {
      deposit(40);
      w.rig.app.chains.reportError("solana", new Error("fetch failed"));
      expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
    });
  });

  it.each(["source", "destination"])("makes none while its %s wallet is disabled, before the quote or during it", async (side) => {
    deposit(40);
    const { id } = side === "source" ? w.eth : w.bsc;
    store().updateWallet(id, { enabled: false });
    expect(await funder.tick()).toMatchObject([{ outcome: "blocked", reason: "A lane wallet is disabled or can't sign" }]);
    expect(relay.asked).toHaveLength(0);
    store().updateWallet(id, { enabled: true });
    relay.during = () => store().updateWallet(id, { enabled: false });
    expect(await funder.tick()).toMatchObject([{ reason: "A lane wallet is disabled or can't sign" }]);
    expect(relay.asked).toHaveLength(1);
    expect(ops()).toHaveLength(0);
    expect(owed()).toHaveLength(1);
  });

  it("makes it on paper, never live, when live trading is not allowed", async () => {
    // Test money: what a real deposit owes waits for live trading (ADR 0005, tests in approval.test.ts).
    deposit(40, { simulated: true });
    const offline = new LaneFunder({
      store: store(),
      prices: w.rig.app.prices,
      chains: w.rig.app.chains,
      scheduler: w.rig.app.scheduler,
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

describe("the stablecoin share of a deposit", () => {
  it("is never moved: the funder carries the other lane's tokens' share and leaves the cash on the wallet the money landed on", async () => {
    await w.rig.close();
    w = await laneWorld([
      { token: ETH_TOKEN, weightBps: 4_000 },
      { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
      { token: "cash", weightBps: 2_000 },
    ]);
    funder = new LaneFunder({
      store: store(),
      prices: w.rig.app.prices,
      chains: w.rig.app.chains,
      scheduler: w.rig.app.scheduler,
      vault,
      bus: w.rig.app.bus,
      config: { allowLive: true },
      relay,
      now: () => clock.now,
    });
    // BNB Smart Chain's stablecoins have 18 decimals.
    const hundred = 100n * 10n ** 18n;
    planDeposit(store(), w.bsc, depositOf(w.rig.app, w.bsc, stable("bsc", "USDT"), hundred));
    expect(await funder.tick()).toMatchObject([{ outcome: "started", paper: false }]);
    const [op] = ops();
    expect(op).toMatchObject({ sourceChain: "bsc", destChain: "ethereum", amount: (40n * 10n ** 18n).toString() });
    expect(consumedBy(op!.id)).toHaveLength(1);
    expect(
      store()
        .openCredits(w.strategy.id)
        .map((c) => [c.amount, c.reservedForLane]),
    ).toEqual([
      [(40n * 10n ** 18n).toString(), null],
      [(20n * 10n ** 18n).toString(), "cash"],
    ]);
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

  it.each([
    ["the source wallet has no coin for the fee", "native", 1_999n, "Waiting for ETH on the source wallet to pay network fees"],
    ["the source wallet is short", ethUsdc(), usd(15), "Waiting: only 15 USDC of 16 USDC are free on the source wallet"],
  ])("names why and backs off, without a quote or a transfer, while %s", async (_name, asset, balance, reason) => {
    const get = vi.mocked(w.rig.app.chains.get);
    const before = get.getMockImplementation()!;
    let have: bigint | null = balance;
    get.mockImplementation((chain) => ({
      ...before(chain),
      getBalance: async (_address: string, a: string) => (a === asset && have !== null ? have : 10n ** 20n),
    }));
    deposit(40);
    expect(await funder.tick()).toMatchObject([{ outcome: "blocked", reason }]);
    const [shown] = await groupWaits({ ...funder["deps"] }, store().getStrategy(w.strategy.id)!, clock.now);
    expect(shown!.note.reason).toBe(reason);
    // An hour of rounds, every 30 s: tried a handful of times, further and further apart.
    const seen = new Set([shown!.note.wait.at]);
    for (let i = 0; i < 120; i++) {
      clock.now += 30_000;
      await funder.tick();
      seen.add((await groupWaits({ ...funder["deps"] }, store().getStrategy(w.strategy.id)!, clock.now))[0]!.note.wait.at);
    }
    expect(seen.size).toBeLessThan(10);
    expect(relay.asked).toHaveLength(0);
    expect(ops()).toHaveLength(0);
    have = null;
    clock.now += 37 * 60_000; // the longest pause is 30 minutes, give or take a fifth
    expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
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

  it("dates a transfer by the funder's own clock, the one the daily cap reads its day from", async () => {
    deposit(40);
    expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
    expect(ops()[0]!.createdAt).toBe(new Date(T0).toISOString());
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
    deposit(40, { simulated: true });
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
    deposit(40, { simulated: true });
    relay.error = new Error("network down");
    const [r] = await funder.tick();
    expect(r).toMatchObject({ outcome: "started", paper: true });
    const arrival = store()
      .openCredits(w.strategy.id)
      .find((c) => c.walletId === w.bsc.id);
    expect(BigInt(arrival!.amount)).toBeLessThan(16n * 10n ** 18n);
    expect(BigInt(arrival!.amount)).toBeGreaterThan(15n * 10n ** 18n);

    deposit(40, { simulated: true });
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

  describe("a chain the strategy no longer buys on", () => {
    const basketId = () => (w.strategy.allocation.mode === "basket" ? w.strategy.allocation.basketId : "");
    const ethOnly = [{ token: ETH_TOKEN, weightBps: 10_000 }];
    const bscOnly = [{ token: BSC_TOKEN, weightBps: 10_000, chain: "bsc" }];
    const putBasket = (items: Record<string, unknown>[]) => w.rig.call("PUT", `/api/baskets/${basketId()}`, { name: "Mix", chain: "ethereum", items });
    const spendableOnEth = () =>
      store()
        .spendableCredits(w.strategy.id, w.eth.id)
        .map((c) => c.amount);

    it("is released when a basket edit takes the chain's tokens out: the lane the money landed on spends it, nobody pays to move it", async () => {
      const d = deposit(40);
      expect(owed().map((c) => c.reservedForLane)).toEqual(["bsc"]);
      expect((await putBasket(ethOnly)).status).toBe(200);
      expect(owed()).toHaveLength(0);
      expect(spendableOnEth().sort()).toEqual([usd(24).toString(), usd(16).toString()].sort());
      // The deposit is still credited once: planning it again adds nothing.
      planDeposit(store(), w.eth, d);
      expect(store().openCredits(w.strategy.id)).toHaveLength(2);
      expect(await funder.tick()).toEqual([]);
      expect(relay.asked).toHaveLength(0);
      expect(ops()).toHaveLength(0);
    });

    it("is released when a strategy edit points it at a basket without the chain", async () => {
      deposit(40);
      const single = await w.rig.call<{ id: string }>("POST", "/api/baskets", { name: "ETH only", chain: "ethereum", items: ethOnly });
      const body = {
        name: "Lanes",
        enabled: true,
        walletId: w.eth.id,
        percentBps: 10_000,
        triggerAssets: ["*"],
        allocation: { mode: "basket", basketId: single.body.id },
      };
      expect((await w.rig.call("PUT", `/api/strategies/${w.strategy.id}`, body)).status).toBe(200);
      expect(owed()).toHaveLength(0);
      expect(spendableOnEth()).toHaveLength(2);
      expect(await funder.tick()).toEqual([]);
      expect(relay.asked).toHaveLength(0);
    });

    it("keeps what a reweighted basket still owes its lanes, and frees it once the chain is gone", async () => {
      deposit(40);
      // The BNB token leaves for Ethereum; the Ethereum token stays (a reweighted basket on the same chains keeps what is owed).
      expect(
        (
          await putBasket([
            { token: ETH_TOKEN, weightBps: 7_000 },
            { token: BSC_TOKEN, weightBps: 3_000, chain: "bsc" },
          ])
        ).status,
      ).toBe(200);
      expect(owed().map((c) => [c.reservedForLane, c.amount])).toEqual([["bsc", usd(16).toString()]]);
      expect((await putBasket(ethOnly)).status).toBe(200);
      expect(owed()).toHaveLength(0);
    });

    it("keeps a reservation for a chain another basket of the strategy's rotation still buys on", async () => {
      deposit(40);
      const other = await w.rig.call<{ id: string }>("POST", "/api/baskets", { name: "BNB", chain: "ethereum", items: bscOnly });
      const body = {
        name: "Lanes",
        enabled: true,
        walletId: w.eth.id,
        percentBps: 10_000,
        triggerAssets: ["*"],
        allocation: { mode: "rotation", basketIds: [basketId(), other.body.id], period: "week", anchor: new Date().toISOString() },
      };
      expect((await w.rig.call("PUT", `/api/strategies/${w.strategy.id}`, body)).status).toBe(200);
      expect((await putBasket(ethOnly)).status).toBe(200);
      expect(owed().map((c) => c.reservedForLane)).toEqual(["bsc"]);
    });

    it("is never moved by the funder: a refund credited back as owed to a lane the strategy has left is released, and Relay is not asked", async () => {
      deposit(10);
      expect((await putBasket(ethOnly)).status).toBe(200);
      store().addCredit({
        strategyId: w.strategy.id,
        walletId: w.eth.id,
        depositId: null,
        asset: ethUsdc(),
        amount: usd(40).toString(),
        reservedForLane: "bsc",
      });
      expect(await funder.tick()).toEqual([]);
      expect(relay.asked).toHaveLength(0);
      expect(ops()).toHaveLength(0);
      expect(owed()).toHaveLength(0);
      expect(spendableOnEth()).toContain(usd(40).toString());
    });

    it("leaves money in a transfer alone: only open credits are released", async () => {
      deposit(40);
      expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
      expect((await putBasket(ethOnly)).status).toBe(200);
      const [op] = ops();
      expect(consumedBy(op!.id)).toHaveLength(1);
      expect(owed()).toHaveLength(0);
    });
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
