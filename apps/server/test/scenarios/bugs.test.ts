import { afterEach, describe, expect, it } from "vitest";
import { MAX_BASKET_ITEMS, type Strategy } from "@diversify/shared";
import { basketItems, seedToken, world, type Report, type World } from "./world.ts";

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

  it("today: Solana's $25.00 is moved, arrives as $24.96, and waits below the $25 it was moved to reach", async () => {
    await run();
    expect(r.transfers).toBe(1);
    expect(r.boughtUsd).toBe(0);
    expect(solanaPot).toBeGreaterThan(24.9);
    expect(solanaPot).toBeLessThan(25);
    expect(r.waits["pot:size"]).toBe(2);
  });

  it.fails("should: what is moved to reach a threshold buys when it arrives (or is not moved yet)", async () => {
    await run();
    expect(r.transfers === 0 || r.buys.solana > 0).toBe(true);
  });
});

describe("2. money that arrives on a chain the basket has left stays there", () => {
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

  it("today: $49.92 sits on Ethereum, owed to nobody, a day and a deposit later", async () => {
    await run();
    expect(r.potUsd).toBeCloseTo(49.92, 2);
    expect(r.waits).toEqual({ "pot:other": 1 });
    expect(r.owedUsd).toBe(0);
  });

  it.fails("should: it is owed to the lanes that still have tokens (what is owed to a chain that left is freed already)", async () => {
    await run();
    expect(r.potUsd).toBeLessThan(1);
  });
});

describe("3. a price that was off for a moment holds a lane for its hold, not for days (fixed)", () => {
  let held: Report;
  let askedWhileHeld = 0;
  let reason: string | null = null;
  const run = async (laterBps: number) => {
    w = await world({ tokens: 20, weights: "equal", moves: true, schedule: { mode: "per_deposit" } });
    // Every Solana quote pays 5% under our own prices: $4.75 for $5.00, read as a route's fixed cost ("$8.34 or more would pass").
    w.impactBps.solana = 500;
    w.deposit("solana", "USDC", 100);
    await w.settle();
    held = await w.report();
    reason = (await w.state()).waitingReason;
    askedWhileHeld = w.quotes.solana;
    w.impactBps.solana = laterBps;
    w.wait(6 * 3_600_000);
    await w.settle();
  };

  it("while the hold is on nothing is asked again, and the reason is the price check's own", async () => {
    await run(5);
    expect([held.buys.solana, held.potUsd, askedWhileHeld]).toEqual([0, 50, 10]);
    expect(reason).toMatch(/Quote pays \$4\.75 for \$5\.00, more than 3\.00% below our own prices/);
    expect(reason).not.toMatch(/below the smallest buy/);
    // Ten tokens held for the same thing are three reasons and a count, not ten.
    expect(reason).toMatch(/; and 7 more\)$/);
    expect(reason!.length).toBeLessThan(900);
  });

  it("the size a refused buy 'would pass at' is tried again once its hold is over, as any other hold is", async () => {
    await run(5);
    await w.check();
    const r = await w.report();
    expect([r.buys.solana, r.potUsd]).toEqual([10, 0]); // the same $5 a token, no second deposit needed
  });

  it("a price that stays off is asked once per hold, and the money waits in the pot", async () => {
    await run(500);
    await w.check();
    const r = await w.report();
    expect([r.buys.solana, r.potUsd]).toEqual([0, 50]);
    expect(w.quotes.solana).toBe(20); // ten on the first pass, ten when the hold was over; none in the rounds between
  });
});

describe("4. the smallest transfer the state names is not the one the funder moves, from Ethereum", () => {
  type Owed = Strategy["state"]["lanes"][number]["owed"][number];
  let owed: Owed | undefined;
  let asked = 0;
  const run = async () => {
    w = await world({ tokens: 6, weights: "equal", moves: true, schedule: { mode: "per_deposit" } });
    w.deposit("ethereum", "USDC", 45);
    await w.settle();
    await w.check();
    owed = (await w.state()).lanes.find((l) => l.chain === "bsc")!.owed[0];
    asked = w.provider.asked.filter((a) => a.to === "bsc").length;
  };

  it("today: $14.99 is owed to BNB Smart Chain, 'waits until $13.21', and is refused for the room the signature needs", async () => {
    await run();
    expect(owed?.usd).toBeCloseTo(14.99, 2);
    expect(owed?.minTransferUsd).toBeCloseTo(13.21, 2);
    expect(owed?.wait?.code).toBe("fee");
    expect(asked).toBe(1);
  });

  it.fails("should: an amount over the smallest transfer shown is moved (or the figure counts the room of the signature, about $16.6)", async () => {
    await run();
    expect(owed === undefined || (owed.minTransferUsd ?? 0) > owed.usd).toBe(true);
  });
});

describe("5. a basket of up to 60 tokens (MAX_BASKET_ITEMS)", () => {
  it("is refused by the API at 61, and saved at 60", async () => {
    w = await world({ tokens: 6, weights: "equal", moves: false, schedule: { mode: "per_deposit" } });
    const save = (tokens: number) => {
      const items = basketItems({ tokens, weights: "equal", mix: { solana: 10, bsc: 0, ethereum: 0 } });
      items.forEach((i, n) => seedToken(w.rig.app, "solana", i.token, `W${n}`, 18));
      return w.rig.call("POST", "/api/baskets", {
        name: `Wide ${tokens}`,
        chain: "solana",
        items: items.map((i) => ({ token: i.token, weightBps: i.weightBps })),
      });
    };
    expect((await save(MAX_BASKET_ITEMS + 1)).status).toBe(400);
    expect((await save(MAX_BASKET_ITEMS)).status).toBe(200);
  });

  it("60 tokens over three chains, saved through the API: $200 buys all 60 in 62 transactions, and the planner's work stays small", async () => {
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

  it("every answer that carries a basket takes 60 tokens: the baskets, the strategy's state, the split preview", async () => {
    w = await world({ tokens: 60, weights: "equal", moves: true, schedule: { mode: "per_deposit" } });
    expect((await w.state()).lanes.length).toBe(3);
    const baskets = await w.rig.call<{ items: unknown[] }[]>("GET", "/api/baskets");
    expect([baskets.status, baskets.body.map((b) => b.items.length)]).toEqual([200, [60]]);
    expect((await w.rig.call("POST", `/api/strategies/${w.strategy.id}/next-split`, {})).status).toBe(200);
  });
});
