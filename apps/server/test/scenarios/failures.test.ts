import { afterEach, describe, expect, it } from "vitest";
import { listBridgeOps } from "../../src/db/bridge-store.ts";
import { world, type World } from "./world.ts";

/**
 * What goes wrong around a basket over three lanes. The single transfer's own failures (a refund, a revert, a short fill, an expired
 * order, a restart between two steps, the owner's switches, deposits held while it runs) are tested where a transfer is signed:
 * test/lanes/bridge-lane.test.ts, funder.test.ts, netting.test.ts, lifecycle-lanes.test.ts. Here: what the rest of the strategy does
 * meanwhile, over three lanes at once, with the invariants of world.ts checked at every step.
 */
const SCHEDULE = { mode: "per_deposit" } as const;
const MIN = 60_000;
let w: World;
afterEach(() => w.close());

// $100: Ethereum's $20 buys 2 of its 4 tokens, the buys worth making (ADR 0024); the other two follow with later deposits.
const twenty = () => world({ tokens: 20, weights: "equal", moves: true, schedule: SCHEDULE });
const transfers = () => listBridgeOps(w.rig.app.store, {}).filter((op) => op.kind === "lane");

describe("one chain down", () => {
  it("as a destination: the other two lanes buy, its share stays where it landed and says why, and moves and buys when the chain is back", async () => {
    w = await twenty();
    w.down.add("bsc");
    const chains = w.rig.app.chains;
    chains.reportError("bsc", new Error("bsc: the node does not answer")); // as the monitor's scan of it reports
    w.deposit("solana", "USDC", 100);
    await w.settle();
    let r = await w.report();
    expect(r.buys).toEqual({ solana: 10, bsc: 0, ethereum: 2 });
    // Nothing is started towards a chain that is down: its $30 is still on Solana, where it can be withdrawn or planned again.
    expect(r.transfers).toBe(1);
    expect([r.potUsd, r.owedUsd]).toEqual([0, 30]);
    expect(r.waits).toEqual({ "owed:other": 1 });
    expect(w.provider.asked.filter((a) => a.to === "bsc")).toEqual([]);
    const owed = (await w.state()).lanes.find((l) => l.chain === "bsc")!.owed[0]!;
    expect(owed.reason).toBe("BNB Smart Chain does not answer right now: nothing is moved there until it does");
    await w.check();

    w.down.delete("bsc");
    chains.reportOk("bsc", 1n);
    w.wait(60 * MIN);
    await w.settle();
    r = await w.report();
    expect(r.buys).toEqual({ solana: 10, bsc: 6, ethereum: 2 });
    expect(r.potUsd + r.owedUsd).toBe(0);
    await w.check();
  });

  it("a transfer already on its way to a chain that goes down is finished: its money arrives and waits there with the chain named", async () => {
    w = await twenty();
    w.provider.extraSec = 120;
    w.deposit("solana", "USDC", 100);
    await w.round();
    expect(transfers().length).toBe(2);
    w.down.add("bsc");
    w.rig.app.chains.reportError("bsc", new Error("bsc: the node does not answer"));
    await w.settle();
    const r = await w.report();
    expect([r.inTransitUsd, r.owedUsd]).toEqual([0, 0]);
    expect(r.potUsd).toBeCloseTo(29.97, 1);
    expect((await w.state()).waitingReason).toMatch(/^BNB Smart Chain: .*the node does not answer/);
    await w.check();
  });

  it("as the chain the deposit landed on: nothing is bought or moved, every part says why, and all of it goes on when the chain is back", async () => {
    w = await twenty();
    w.down.add("ethereum");
    w.deposit("ethereum", "USDC", 100);
    await w.settle();
    let r = await w.report();
    expect([r.boughtUsd, r.transfers, r.potUsd, r.owedUsd]).toEqual([0, 0, 20, 80]);
    expect(r.waits).toEqual({ "owed:provider": 2, "pot:other": 1 });
    expect(w.provider.asked.length).toBe(0); // no quote is asked for while the move's own fee is unknown
    await w.check();

    w.down.delete("ethereum");
    w.wait(60 * MIN);
    await w.settle();
    r = await w.report();
    expect(r.buys).toEqual({ solana: 10, bsc: 6, ethereum: 2 });
    expect(r.transfers).toBe(2);
    await w.check();
  });
});

describe("the provider between the chains", () => {
  it("not answering for an hour: the landing lane buys, the rest stays owed and is asked for about every ten minutes, then moves", async () => {
    w = await twenty();
    w.provider.down = true;
    w.deposit("bsc", "USDT", 100);
    await w.settle();
    for (let i = 0; i < 6; i++) {
      w.wait(10 * MIN);
      await w.settle();
    }
    let r = await w.report();
    expect(r.buys).toEqual({ solana: 0, bsc: 6, ethereum: 0 });
    expect([r.owedUsd, r.waits]).toEqual([70, { "owed:provider": 2 }]);
    const toSolana = w.provider.asked.filter((a) => a.to === "solana").map((a) => a.at);
    expect(toSolana.length).toBeGreaterThanOrEqual(4);
    expect(toSolana.length).toBeLessThanOrEqual(8);
    for (let i = 1; i < toSolana.length; i++) expect(toSolana[i]! - toSolana[i - 1]!).toBeGreaterThanOrEqual(5 * MIN);
    await w.check();

    w.provider.down = false;
    w.wait(120 * MIN); // the pause between tries has grown meanwhile
    await w.settle();
    r = await w.report();
    expect(r.buys).toEqual({ solana: 10, bsc: 6, ethereum: 2 });
    await w.check();
  });

  it("asking eight times its price: nothing is moved over the owner's limit, and it moves once the price is back", async () => {
    w = await twenty();
    w.provider.costTimes = 8;
    w.deposit("solana", "USDC", 100);
    await w.settle();
    let r = await w.report();
    expect(r.buys).toEqual({ solana: 10, bsc: 0, ethereum: 0 });
    expect([r.transfers, r.owedUsd, r.waits]).toEqual([0, 50, { "owed:fee": 2 }]);
    expect(w.provider.asked.length).toBe(2); // once per lane, then not before ten minutes have passed
    await w.check();

    w.provider.costTimes = 1;
    w.wait(11 * MIN);
    await w.settle();
    r = await w.report();
    expect(r.buys).toEqual({ solana: 10, bsc: 6, ethereum: 2 });
    expect(r.feePct).toBeLessThan(0.5);
    await w.check();
  });
});

describe("a restart in the middle of two transfers", () => {
  it("starts neither again: both arrive once, no new quote is asked for, and everything is bought", async () => {
    w = await twenty();
    w.provider.extraSec = 300;
    w.deposit("solana", "USDC", 200);
    await w.round();
    expect(transfers().map((op) => [op.destChain, op.state])).toEqual([
      ["bsc", "APPROVED"],
      ["ethereum", "APPROVED"],
    ]);
    const asked = w.provider.asked.length;
    await w.check();

    await w.restart();
    await w.round();
    await w.round();
    expect(transfers().length).toBe(2);
    expect(w.provider.asked.length).toBe(asked);
    expect((await w.report()).inTransitUsd).toBe(100);
    await w.check();

    await w.settle();
    const r = await w.report();
    expect(r.buys).toEqual({ solana: 10, bsc: 6, ethereum: 4 });
    expect([r.transfers, r.potUsd, r.owedUsd, r.inTransitUsd]).toEqual([2, 0, 0, 0]);
    await w.check();
  });
});

describe("deposits while transfers are under way", () => {
  it("are netted first, across coins and lanes, and only what is left starts transfers of its own", async () => {
    w = await twenty();
    w.provider.extraSec = 120;
    w.deposit("bsc", "USDT", 100);
    await w.round();
    w.deposit("bsc", "USDT", 100);
    w.deposit("solana", "USDC", 40);
    await w.round();
    await w.check();
    expect(transfers().map((op) => `${op.sourceChain}>${op.destChain} $${op.usdValue}`)).toEqual([
      // BNB Smart Chain owed Solana $50 in USDT and Ethereum $20; Solana owed BNB Smart Chain $12 and Ethereum $8 in USDC. Solana keeps
      // its $20 (ADR 0028): $12 against what BNB Smart Chain owed it, and its $8 for Ethereum is BNB Smart Chain's to send instead.
      "bsc>solana $30",
      "bsc>ethereum $28",
      "bsc>solana $50",
      "bsc>ethereum $20",
    ]);
    expect(
      w.rig.app.store
        .listEvents({ type: "lanes.netted", limit: 5 })
        .map((e) => e.message.replace(/^[^:]*: /, ""))
        .sort(),
    ).toEqual([
      "BNB Smart Chain owed Solana $12.00 in USDT and was owed it in USDC; each keeps its own",
      "Solana keeps $8.00 in USDC it owed Ethereum; BNB Smart Chain now owes Ethereum its $8.00 in USDT",
    ]);

    await w.settle();
    const r = await w.report();
    // Fewer buys than three deposits made before: what a lane kept joined the batch of its own share, Ethereum got one sum for two, and "auto" spends it on few tokens (ADR 0024).
    expect(r.buys).toEqual({ solana: 30, bsc: 12, ethereum: 4 });
    expect([r.transfers, r.owedUsd, r.potUsd, r.waits]).toEqual([4, 0, 0, {}]);
    expect(r.boughtUsd).toBeGreaterThan(239.7);
    await w.check();
  });
});

describe("the emergency stop", () => {
  it("with two transfers approved and buys under way: nothing more is bought or started; all of it goes on when the stop is off", async () => {
    w = await twenty();
    w.provider.extraSec = 60;
    w.deposit("bsc", "USDT", 200);
    await w.round();
    await w.round();
    w.rig.app.store.updateSettings({ killSwitch: true });
    const before = await w.report();
    expect(before.inTransitUsd).toBe(140);
    w.deposit("solana", "USDC", 50);
    await w.settle();
    w.wait(30 * MIN);
    await w.settle();
    const stopped = await w.report();
    expect(stopped.buys).toEqual(before.buys);
    expect(transfers().length).toBe(2);
    expect(stopped.inTransitUsd).toBe(140);
    await w.check();

    w.rig.app.store.updateSettings({ killSwitch: false });
    await w.settle();
    const r = await w.report();
    expect(r.tokensBought).toBe(20);
    expect(r.inTransitUsd).toBe(0);
    expect(r.boughtUsd).toBeGreaterThan(239);
    await w.check();
  });
});

describe("a chain taken out of the basket with money on its way there", () => {
  it("the transfer still arrives, once; the money then sits on a lane with nothing to buy, and the state says so", async () => {
    w = await world({ tokens: 6, weights: "equal", moves: true, schedule: SCHEDULE });
    w.provider.extraSec = 600;
    w.deposit("solana", "USDC", 300);
    await w.round();
    await w.round();
    expect((await w.report()).inTransitUsd).toBeCloseTo(149.94, 2);

    const store = w.rig.app.store;
    const basket = store.getBasket((w.strategy.allocation as { basketId: string }).basketId)!;
    const left = basket.items.filter((i) => i.chain !== "ethereum");
    left[0]!.weightBps += 10_000 - left.reduce((n, i) => n + i.weightBps, 0);
    const edit = await w.rig.call("PUT", `/api/baskets/${basket.id}`, { name: basket.name, chain: basket.chain, items: left });
    expect(edit.status).toBe(200);

    w.wait(700_000);
    await w.settle();
    const r = await w.report();
    expect(transfers().map((op) => [op.destChain, op.state])).toEqual([
      ["bsc", "DELIVERED"],
      ["ethereum", "DELIVERED"],
    ]);
    expect(r.buys).toEqual({ solana: 5, bsc: 2, ethereum: 0 });
    expect(r.potUsd).toBeCloseTo(49.94, 2);
    expect((await w.state()).waitingReason).toBe(
      "Ethereum: No basket of this strategy has tokens on Ethereum: $49.94 stays on this wallet until it is withdrawn or a basket buys here again",
    );
    await w.check();
  });
});
