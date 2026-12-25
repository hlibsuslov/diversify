import { afterEach, describe, expect, it } from "vitest";
import type { Strategy } from "@diversify/shared";
import { listBridgeOps } from "../../src/db/bridge-store.ts";
import { basketItems, world, type Report, type World } from "./world.ts";

/**
 * What the scenarios found (docs/research/2026-12-24-scenarios.md, "Found"). Each has the run that shows it, pinned as it behaves today,
 * and beside it the behaviour that would be right, marked `it.fails`: the fix turns that one red, and it is then made a plain test.
 * Nothing is lost in any of them (the invariants hold); money waits where it need not, or the owner is told a wrong figure.
 */
let w: World;
afterEach(() => w?.close());
const DAY = 86_400_000;

describe("1. a threshold strategy pays for a move that then can't buy", () => {
  let r: Report;
  let solanaPot: number;
  const run = async () => {
    w = await world({ tokens: 6, weights: "equal", moves: true, schedule: { mode: "threshold", minBatchUsd: 25 } });
    w.deposit("bsc", "USDT", 50);
    await w.settle();
    await w.check();
    r = await w.report();
    solanaPot = (await w.state()).lanes.find((l) => l.chain === "solana")!.potUsd ?? 0;
  };

  it("what would arrive below the threshold is not moved: $25.00 less the most a move may cost stays owed, and says what it waits for", async () => {
    await run();
    expect(r.transfers).toBe(0);
    expect(solanaPot).toBe(0);
    const solana = (await w.state()).lanes.find((l) => l.chain === "solana")!;
    expect(solana.owed.map((o) => Math.round(o.usd))).toEqual([25]);
    const wait = solana.owed[0]!.wait!;
    expect(wait).toMatchObject({ code: "pot", needUsd: 25 });
    expect(wait.haveUsd).toBeCloseTo(24.88, 2); // $25.01 less 0.5%
  });

  it("the next deposit makes up the sum: it is moved, and bought when it arrives", async () => {
    await run();
    w.deposit("bsc", "USDT", 10);
    await w.settle();
    await w.check();
    r = await w.report();
    expect(r.transfers).toBe(1);
    expect(r.buys.solana).toBeGreaterThan(0);
  });
});

describe("2. money that arrives on a chain the basket has left is that lane's free money (ADR 0011)", () => {
  let r: Report;
  const run = async () => {
    w = await world({ tokens: 6, weights: "equal", moves: true, schedule: { mode: "per_deposit" } });
    w.provider.extraSec = 600;
    w.deposit("solana", "USDC", 300);
    await w.round();
    await w.round();
    const store = w.rig.app.store;
    const basket = store.getBasket((w.strategy.allocation as { basketId: string }).basketId)!;
    const left = basket.items.filter((i) => i.chain !== "ethereum");
    left[0]!.weightBps += 10_000 - left.reduce((n, i) => n + i.weightBps, 0);
    await w.rig.call("PUT", `/api/baskets/${basket.id}`, { name: basket.name, chain: basket.chain, items: left });
    w.wait(700_000);
    await w.settle();
    // A day and a deposit later: still there.
    w.wait(DAY);
    w.deposit("solana", "USDC", 30);
    await w.settle();
    await w.check();
    r = await w.report();
  };

  it("stays on Ethereum, counted once, and the lane says what it is: nothing pays to move it back", async () => {
    await run();
    expect(r.potUsd).toBeCloseTo(49.94, 2);
    expect(r.owedUsd).toBe(0);
    // No second, paid, move back.
    expect(listBridgeOps(w.rig.app.store, {}).filter((op) => op.sourceChain === "ethereum")).toEqual([]);
    const state = await w.state();
    const lane = state.lanes.find((l) => l.chain === "ethereum")!;
    expect(lane.potUsd).toBeCloseTo(49.94, 2);
    expect(lane.potWait).toMatchObject({ code: "other", haveUsd: lane.potUsd });
    expect(state.waitingReason).toBe(
      "Ethereum: No basket of this strategy has tokens on Ethereum: $49.94 stays on this wallet until it is withdrawn or a basket buys here again",
    );
    // The lanes that still have tokens count none of it.
    expect(state.lanes.filter((l) => l.chain !== "ethereum").reduce((n, l) => n + (l.potUsd ?? 0) + l.owed.reduce((m, o) => m + o.usd, 0), 0)).toBe(0);
  });
});

describe("3. a price that was off for a moment keeps a whole lane from buying for days", () => {
  const days: Report[] = [];
  let reason: string | null = null;
  const run = async () => {
    days.length = 0;
    w = await world({ tokens: 20, weights: "equal", moves: true, schedule: { mode: "per_deposit" } });
    // Every Solana quote pays 5% under our own prices, for the first pass only.
    w.impactBps.solana = 500;
    w.deposit("solana", "USDC", 100);
    await w.settle();
    w.impactBps.solana = 5;
    w.wait(6 * 3_600_000);
    await w.settle();
    days.push(await w.report());
    for (let day = 2; day <= 3; day++) {
      w.wait(DAY);
      w.deposit("solana", "USDC", 100);
      await w.settle();
      await w.check();
      days.push(await w.report());
      if (day === 2) reason = (await w.state()).waitingReason;
    }
  };

  it("today: the $5 buys are read as too small for the route ($8.34 would pass), never asked again, and wait for the third deposit", async () => {
    await run();
    const [first, second, third] = days as [Report, Report, Report];
    expect(first.buys.solana).toBe(0);
    expect(w.quotes.solana).toBe(20); // ten refused on day one, none on day two, ten on day three
    expect([second.buys.solana, second.potUsd]).toEqual([0, 100]);
    // The reason names the network fee's smallest buy, not the $8.34 the shares are held to.
    expect(reason).toMatch(/share of each token is below the smallest buy \(\$0\.043/);
    expect([third.buys.solana, third.potUsd]).toEqual([10, 0]); // $15 a token at once
  });

  it.fails("should: the size a refused buy 'would pass at' is tried again once its hold is over, as any other hold is", async () => {
    await run();
    expect(days[0]!.buys.solana).toBeGreaterThan(0);
  });
});

describe("4. the smallest transfer the state names is the one the funder moves, from Ethereum (fixed)", () => {
  type Owed = Strategy["state"]["lanes"][number]["owed"][number];
  let owed: Owed | undefined;
  let asked = 0;
  const run = async (usd: number) => {
    w = await world({ tokens: 6, weights: "equal", moves: true, schedule: { mode: "per_deposit" } });
    w.deposit("ethereum", "USDC", usd);
    await w.settle();
    await w.check();
    owed = (await w.state()).lanes.find((l) => l.chain === "bsc")!.owed[0];
    asked = w.provider.asked.filter((a) => a.to === "bsc").length;
  };

  // Before: the state said "waits until $13.21" and the funder refused $14.99 for the room the signature needs (twice the network fee
  // on Ethereum, lane-gas.ts). The figure now counts that room (packages/shared/src/lanes.ts, minTransferUsd): $12.89 at the stub's fees.
  it("a third of $38 is under the figure: it waits with it, and nobody is asked for a quote", async () => {
    await run(38);
    expect(owed?.usd).toBeCloseTo(12.66, 2);
    expect(owed?.minTransferUsd).toBeCloseTo(12.89, 2);
    expect(owed?.wait).toMatchObject({ code: "size", needUsd: owed?.minTransferUsd });
    // Its cost alone is under the limit: what holds it is the room, and the reason says so.
    expect(owed?.wait?.costPct).toBeLessThan(0.5);
    expect(owed?.reason).toMatch(/^Waits until \$12\.89: .* too close to the 0\.5% bridge fee limit/);
    expect(asked).toBe(0);
  });

  it("a third of $39 is 10 cents over it: one quote, and it moves", async () => {
    await run(39);
    expect(owed).toBeUndefined();
    expect(asked).toBe(1);
    expect((await w.report()).buys.bsc).toBe(2);
  });

  it("an amount over the smallest transfer shown is moved (the scenario that found it: $14.99)", async () => {
    await run(45);
    expect(owed === undefined || (owed.minTransferUsd ?? 0) > owed.usd).toBe(true);
    expect(owed).toBeUndefined();
    expect(asked).toBe(1);
  });
});

describe("5. a basket of more than 20 tokens", () => {
  it("is refused by the API at 21", async () => {
    w = await world({ tokens: 6, weights: "equal", moves: false, schedule: { mode: "per_deposit" } });
    const items = basketItems({ tokens: 21, weights: "equal", mix: { solana: 10, bsc: 0, ethereum: 0 } }).map((i) => ({
      token: i.token,
      weightBps: i.weightBps,
    }));
    const res = await w.rig.call("POST", "/api/baskets", { name: "Wide", chain: "solana", items });
    expect(res.status).toBe(400);
  });

  it("60 tokens over three chains, stored below the API: $200 buys all 60 in 62 transactions, and the planner's work stays small", async () => {
    w = await world({ tokens: 60, weights: "equal", moves: true, schedule: { mode: "per_deposit" } });
    w.deposit("solana", "USDC", 200);
    await w.settle();
    await w.check();
    const r = await w.report();
    expect([r.tokensBought, r.transfers, r.txs]).toEqual([60, 2, 62]);
    expect(r.feePct).toBeLessThan(0.5);
    expect(r.maxDriftPp).toBeLessThan(0.2);
    // One quote for each buy and no more: nothing asks per token per pass.
    expect(w.quotes.solana + w.quotes.bsc + w.quotes.ethereum).toBe(60);
    // A pass of the scheduler over the settled strategy, real time on the stubs.
    const t = performance.now();
    for (let i = 0; i < 20; i++) await w.rig.app.scheduler.tick();
    expect((performance.now() - t) / 20).toBeLessThan(50);
  });

  it("today: the strategy can be read with 60 tokens, the basket can't (the response has the same limit of 20)", async () => {
    w = await world({ tokens: 60, weights: "equal", moves: true, schedule: { mode: "per_deposit" } });
    expect((await w.state()).lanes.length).toBe(3);
    expect((await w.rig.call("GET", "/api/baskets")).status).toBe(500);
  });

  it.fails("should: every answer that carries a basket takes what the store holds", async () => {
    w = await world({ tokens: 60, weights: "equal", moves: true, schedule: { mode: "per_deposit" } });
    expect((await w.rig.call("GET", "/api/baskets")).status).toBe(200);
  });
});
