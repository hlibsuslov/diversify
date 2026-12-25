import { describe, expect, it, vi } from "vitest";
import { CLOSE_CONFIRMATION, ordinaryRouteFills, type StrategyReadiness, type Tradability } from "@diversify/shared";
import {
  GOLD,
  OIL,
  A,
  B,
  C,
  mUSD,
  EUR,
  COLD,
  usd,
  WEIGHTS,
  app,
  server,
  measured,
  unmeasured,
  api,
  setup,
  executions,
  inUsd,
  keptFor,
  potOf,
  spentOn,
  idle,
  settle,
  deposit,
  WEEKLY,
} from "./venue-minimum.setup.ts";

// Rotation under limits and basket edits is in venue-minimum-rotation.test.ts; the app both use is venue-minimum.setup.ts.

describe("a token whose only venue takes no order under $1", () => {
  for (const mode of ["instant", "adaptive"] as const)
    for (const catchUpBps of [0, 5_000])
      it(`${mode}, catch-up ${catchUpBps}: weekly deposits end at the target weights, every slice at the minimum, nothing lost`, async () => {
        const { w, s } = await setup({ executionMode: mode, catchUpBps });
        let total = 0;
        for (const amount of WEEKLY) {
          await deposit(w, s, amount);
          total += amount;
          const spent = [...spentOn(s).values()].reduce((a, b) => a + b, 0);
          expect(spent + potOf(s)).toBeCloseTo(total, 4);
        }
        expect(executions(s).filter((e) => e.status !== "confirmed")).toEqual([]);
        const spent = spentOn(s);
        for (const { token, weightBps } of WEIGHTS) {
          const target = (total * weightBps) / 10_000;
          // Off by less than one buy at the venue's minimum, and only downwards for a token that waits.
          expect(Math.abs((spent.get(token) ?? 0) + keptFor(s, token) - target)).toBeLessThan(0.02);
        }
        for (const e of executions(s).filter((x) => x.assetOut === GOLD || x.assetOut === OIL)) expect(inUsd(e)).toBeGreaterThanOrEqual(1.05);
        expect(keptFor(s, GOLD)).toBeLessThan(1.05);
        expect(keptFor(s, OIL)).toBeLessThan(1.05);
      });

  it("says how much is there of how much is needed, while the others are bought", async () => {
    const { w, s } = await setup();
    await deposit(w, s, 5);
    expect([...spentOn(s).keys()].sort()).toEqual([A, B, C].sort());
    expect(keptFor(s, GOLD)).toBeCloseTo(0.35, 6);
    const note = app.store.openCredits(s.id).find((c) => c.reservedFor === GOLD) as unknown as { id: string };
    expect(app.store.db.prepare("SELECT note FROM credits WHERE id = ?").get(note.id)).toMatchObject({ note: expect.stringMatching(/below the \$1\.05/) });
    expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toBe(
      "Accumulating for the smallest order of their venue: mV0 $0.35 of $1.05, mV1 $0.25 of $1.05",
    );
    const r = await api<StrategyReadiness>("GET", `/api/strategies/${s.id}/readiness`);
    expect(r.assets.find((a) => a.token === GOLD)!.minimum).toMatchObject({
      economicUsd: 1.05,
      reservedUsd: expect.closeTo(0.35, 6),
      missingUsd: expect.closeTo(0.7, 6),
      reason: "$0.35 is kept for it; a buy needs $1.05, $0.70 more",
    });
  });

  it('"auto": a pot worth one buy, whose token of choice is under its venue\'s minimum, still buys the others (ADR 0024)', async () => {
    const items = [
      { token: GOLD, weightBps: 5_000 },
      { token: A, weightBps: 2_500 },
      { token: B, weightBps: 2_500 },
    ];
    const { w, s } = await setup({ maxAssetsPerBuy: "auto", maxFeePct: 2 }, items);
    // A buy costs $0.0008: the smallest is $0.04, one worth making $0.16. $0.15 would go to the stock alone, which its venue won't take.
    await deposit(w, s, 0.15);
    expect([...spentOn(s).keys()]).toEqual([A]);
    expect(spentOn(s).get(A)).toBeCloseTo(0.05, 4);
    expect(keptFor(s, GOLD)).toBeCloseTo(0.1, 4);
  });

  it("a pot of such tokens alone waits as a whole, with the figures", async () => {
    const { w, s } = await setup({}, [
      { token: GOLD, weightBps: 6_000 },
      { token: OIL, weightBps: 4_000 },
    ]);
    await deposit(w, s, 1);
    expect(executions(s)).toEqual([]);
    expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toMatch(/largest share, mV0, is \$0\.60 of the \$1\.05/);
    await deposit(w, s, 1);
    expect(spentOn(s).get(GOLD)).toBeCloseTo(1.2, 6);
    expect(keptFor(s, OIL)).toBeCloseTo(0.8, 6);
  });

  it("keeps the share of a token under 'redistribute' as well: nothing of it goes to the others", async () => {
    const { w, s } = await setup({ unavailableFunds: "redistribute" });
    await deposit(w, s, 5);
    expect(keptFor(s, GOLD)).toBeCloseTo(0.35, 6);
    expect(spentOn(s).get(A)).toBeCloseTo(2, 6);
  });

  it("takes kept money along when a batch's own share reaches the minimum: none of it is stranded", async () => {
    const { w, s } = await setup();
    await deposit(w, s, 5);
    await deposit(w, s, 30); // $2.10 for the first, $1.50 for the second
    expect(spentOn(s).get(GOLD)).toBeCloseTo(2.45, 6);
    expect(spentOn(s).get(OIL)).toBeCloseTo(1.75, 6);
    expect(potOf(s)).toBeCloseTo(0, 6);
  });

  describe("deposits in more than one coin", () => {
    const TWO = [
      { token: GOLD, weightBps: 6_000 },
      { token: OIL, weightBps: 4_000 },
    ];

    it("a coin's small part keeps only itself back, not the other coin's money", async () => {
      const { w, s } = await setup({ triggerAssets: [mUSD, EUR] }, TWO);
      app.chains.mock.injectDeposit(w.address, EUR, usd(1.5));
      await deposit(w, s, 50);
      expect(spentOn(s).get(GOLD)).toBeCloseTo(30, 4);
      expect(spentOn(s).get(OIL)).toBeCloseTo(20, 4);
      expect(potOf(s)).toBeCloseTo(1.5, 4);
      for (let i = 0; i < 6; i++) await deposit(w, s, 50);
      expect(potOf(s)).toBeCloseTo(1.5, 4);
      await deposit(w, s, 1.5, EUR);
      expect(potOf(s)).toBeCloseTo(0, 4);
    });

    it("money already kept counts when the next share is small as well", async () => {
      const { w, s } = await setup({ triggerAssets: [mUSD, EUR] }, TWO);
      app.chains.mock.injectDeposit(w.address, EUR, usd(1.5));
      await deposit(w, s, 50); // $0.90 and $0.60 kept in the other coin
      await deposit(w, s, 0.5, EUR);
      expect(spentOn(s).get(GOLD)).toBeCloseTo(31.2, 4);
      expect(idle(s, EUR, OIL)).toBeCloseTo(0.8, 4);
      expect(potOf(s)).toBeCloseTo(0.8, 4);
    });

    // Every (token, coin) slice is on its own: what is idle is less than what each one waits for, whatever arrives and in what order.
    for (const seed of [1, 2, 3, 4, 5, 6])
      it(`never lets money pile up: random coins, weights and weekly deposits (${seed})`, async () => {
        let x = seed * 7_919;
        const random = () => {
          x = (x * 48_271) % 2_147_483_647;
          return x / 2_147_483_647;
        };
        const raw = [GOLD, OIL, A, B].slice(0, 2 + Math.floor(random() * 3)).map((token) => ({ token, n: 1 + Math.floor(random() * 9) }));
        const sum = raw.reduce((n, r) => n + r.n, 0);
        const items = raw.map((r) => ({ token: r.token, weightBps: Math.floor((r.n / sum) * 10_000) }));
        items[0]!.weightBps += 10_000 - items.reduce((n, i) => n + i.weightBps, 0);
        const { w, s } = await setup(
          { triggerAssets: [mUSD, EUR], executionMode: random() < 0.5 ? "instant" : "adaptive", catchUpBps: random() < 0.5 ? 0 : 5_000 },
          items,
        );
        let total = 0;
        for (let week = 0; week < 14; week++) {
          for (const asset of [mUSD, EUR]) {
            if (random() < 0.4) continue;
            const amount = Math.round((0.5 + random() ** 3 * 40) * 100) / 100;
            app.chains.mock.injectDeposit(w.address, asset, usd(amount));
            total += amount;
          }
          await app.monitor.tick("mock");
          await settle(s);
          const spent = [...spentOn(s).values()].reduce((a, b) => a + b, 0);
          expect(spent + potOf(s)).toBeCloseTo(total, 3);
          const venue = items.filter((i) => i.token === GOLD || i.token === OIL);
          for (const asset of [mUSD, EUR])
            for (const { token } of venue) expect(idle(s, asset, token), `week ${week}: ${asset} kept for ${token}`).toBeLessThan(1.06);
          expect(potOf(s), `week ${week}: idle`).toBeLessThan(venue.length * 2 * 1.05 + 0.3);
        }
        expect(executions(s).filter((e) => e.status !== "confirmed")).toEqual([]);
        const last = spentOn(s);
        for (const { token } of items) expect(last.get(token) ?? 0, token).toBeGreaterThan(0);
      });
  });

  describe("a rotation of baskets", () => {
    it("keeps what a token outside today's basket is owed, and buys it once it is enough", async () => {
      vi.useFakeTimers({ now: Date.parse("2026-12-21T12:00:00Z"), toFake: ["Date"] });
      try {
        const basket = (name: string, items: typeof WEIGHTS) => api<{ id: string }>("POST", "/api/baskets", { name, chain: "mock", items });
        const [first, other] = [await basket("R1", WEIGHTS), await basket("R2", [{ token: C, weightBps: 10_000 }])];
        const { w, s } = await setup({
          allocation: { mode: "rotation", period: "day", basketIds: [first.id, other.id], anchor: "2026-12-21T00:00:00.000Z" },
        });
        for (const days of [0, 1, 2, 3, 4, 5]) {
          vi.setSystemTime(Date.parse("2026-12-21T12:00:00Z") + days * 86_400_000);
          for (const t of [GOLD, OIL]) measured(t, 0.35, false);
          await deposit(w, s, 5);
          expect(keptFor(s, GOLD) + (spentOn(s).get(GOLD) ?? 0)).toBeCloseTo(0.35 * (1 + Math.floor(days / 2)), 4);
        }
        expect(spentOn(s).get(GOLD)).toBeCloseTo(1.05, 4);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("a change of other weights leaves what was gathered with its token while the buy it made up is unsigned", async () => {
    const { w, s } = await setup();
    for (const amount of [5, 5]) await deposit(w, s, amount);
    app.chains.mock.injectDeposit(w.address, mUSD, usd(5));
    await app.monitor.tick("mock");
    await app.scheduler.tick();
    expect(
      executions(s)
        .filter((e) => e.assetOut === GOLD)
        .map((e) => [e.status, inUsd(e)]),
    ).toEqual([["pending", 1.05]]);
    const { basketId } = app.store.getStrategy(s.id)!.allocation as { basketId: string };
    const items = WEIGHTS.map((i) => (i.token === A ? { ...i, weightBps: 4_500 } : i.token === B ? { ...i, weightBps: 2_300 } : i));
    const res = await server.inject({ method: "PUT", url: `/api/baskets/${basketId}`, payload: { name: "Edited", chain: "mock", items } });
    expect(res.statusCode, res.body).toBe(200);
    expect(keptFor(s, GOLD)).toBeCloseTo(1.05, 6);
    await settle(s);
    expect(spentOn(s).get(GOLD)).toBeGreaterThanOrEqual(1.05);
  });

  it("a change of other weights leaves a hold alone; a change of its own frees it", async () => {
    const { w, s, input } = await setup();
    await deposit(w, s, 5);
    const { basketId } = app.store.getStrategy(s.id)!.allocation as { basketId: string };
    const reweigh = async (weights: number[]) => {
      const items = WEIGHTS.map((i, n) => ({ token: i.token, weightBps: weights[n]! }));
      const res = await server.inject({ method: "PUT", url: `/api/baskets/${basketId}`, payload: { name: "Edited", chain: "mock", items } });
      expect(res.statusCode, res.body).toBe(200);
      await app.scheduler.tick();
    };
    await reweigh([700, 500, 4_500, 2_300, 2_000]);
    expect(keptFor(s, GOLD)).toBeCloseTo(0.35, 6);
    expect(keptFor(s, OIL)).toBeCloseTo(0.25, 6);
    await reweigh([900, 500, 4_300, 2_300, 2_000]);
    expect(keptFor(s, OIL)).toBeGreaterThanOrEqual(0.25);
    expect(keptFor(s, GOLD)).toBeCloseTo(0.0315, 3); // its share of its own freed $0.35
    // Whether a token keeps its share at all is the policy's: a new one frees everything.
    const put = await server.inject({ method: "PUT", url: `/api/strategies/${s.id}`, payload: { ...input, unavailableFunds: "redistribute" } });
    expect(put.statusCode, put.body).toBe(200);
    await app.scheduler.tick();
    expect(keptFor(s, OIL)).toBeLessThan(0.25);
  });

  it("a hold stored without its weights, as an earlier build wrote it, is freed by an edit and stops nothing", async () => {
    const { w, s } = await setup();
    await deposit(w, s, 5);
    expect(keptFor(s, GOLD)).toBeCloseTo(0.35, 6);
    app.store.db
      .prepare("UPDATE batches SET plan = json_set(json_remove(plan, '$.venueHolds.weights'), '$.venueHolds.tokens', json_array(?)) WHERE strategy_id = ?")
      .run(GOLD, s.id);
    const { basketId } = app.store.getStrategy(s.id)!.allocation as { basketId: string };
    const items = WEIGHTS.map((i) => (i.token === A ? { ...i, weightBps: 4_500 } : i.token === B ? { ...i, weightBps: 2_300 } : i));
    const res = await server.inject({ method: "PUT", url: `/api/baskets/${basketId}`, payload: { name: "Edited", chain: "mock", items } });
    expect(res.statusCode, res.body).toBe(200);
    await settle(s);
    expect([...spentOn(s).values()].reduce((a, b) => a + b, 0) + potOf(s)).toBeCloseTo(5, 3);
  });

  describe("the hold ends", () => {
    it("at once when the owner turns the venue off", async () => {
      const { w, s } = await setup();
      await deposit(w, s, 5);
      app.chains.mock.venueDepthUsd = null;
      await app.scheduler.tick();
      expect(executions(s).filter((e) => e.assetOut === GOLD)).toHaveLength(1);
    });

    it("when another route is measured to fill the slice", async () => {
      const { w, s } = await setup();
      await deposit(w, s, 5);
      measured(GOLD, 10, true);
      app.chains.mock.pairDepthUsd.set(`${mUSD}>${GOLD}`, 1_000_000);
      await settle(s);
      expect(spentOn(s).get(GOLD)).toBeCloseTo(0.35, 6);
      expect(keptFor(s, OIL)).toBeCloseTo(0.25, 6);
    });

    it("never begins for a strategy that can't use the venue: it doesn't forward, and the venue pays only the wallet", async () => {
      const { w, s } = await setup({ destination: { mode: "forward", address: COLD, delivery: "direct_or_defer" } });
      app.chains.mock.injectDeposit(w.address, mUSD, usd(5));
      await app.monitor.tick("mock");
      await app.scheduler.tick();
      expect(executions(s).some((e) => e.assetOut === GOLD)).toBe(true);
    });

    it("never begins on a guess: with no measurement the slice is tried, and only its refusal makes the money wait for the minimum", async () => {
      unmeasured(GOLD);
      const { w, s } = await setup();
      await deposit(w, s, 5);
      expect(executions(s).filter((e) => e.assetOut === GOLD)).toHaveLength(1);
      expect(spentOn(s).get(GOLD)).toBeUndefined();
      expect(keptFor(s, GOLD)).toBeCloseTo(0.35, 6);
      // Its next check is due, and it is not tried again below the minimum.
      app.store.db.prepare("UPDATE asset_status SET next_check_at = 0").run();
      await settle(s);
      expect(executions(s).filter((e) => e.assetOut === GOLD)).toHaveLength(1);
      expect(app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason).toMatch(/mV0 \$0\.35 of \$1\.05/);
      // A day later neither the refusal nor a measurement says anything: it is tried once more.
      app.store.db.prepare("UPDATE asset_status SET last_failure_at = ?").run(new Date(Date.now() - 25 * 3_600_000).toISOString());
      await app.scheduler.tick();
      expect(executions(s).filter((e) => e.assetOut === GOLD)).toHaveLength(2);
    });

    it("never begins when the owner's cap on one trade is under the minimum", async () => {
      const { w, s } = await setup({ maxTradeUsd: 1 });
      app.chains.mock.injectDeposit(w.address, mUSD, usd(2));
      await app.monitor.tick("mock");
      await app.scheduler.tick();
      expect(executions(s).some((e) => e.assetOut === GOLD)).toBe(true);
    });
  });

  it("buys what a conversion gave back at a smaller margin: it lost a little on the way, and must not wait for it again", async () => {
    const { w, s } = await setup();
    await deposit(w, s, 5); // its batch is what the credits below come from
    const batch = executions(s)[0]!;
    const keep = (token: string, amount: number, convertedFrom?: string) => {
      app.store.db
        .prepare("UPDATE credits SET amount = ?, converted_from = ? WHERE strategy_id = ? AND reserved_for = ? AND batch_id IS NULL")
        .run(usd(amount).toString(), convertedFrom ?? null, s.id, token);
    };
    app.chains.mock.injectDeposit(w.address, mUSD, usd(2));
    keep(GOLD, 1.03, batch.id);
    keep(OIL, 1.03);
    await app.scheduler.tick();
    expect(executions(s).filter((e) => e.assetOut === GOLD)).toHaveLength(1);
    expect(executions(s).filter((e) => e.assetOut === OIL)).toHaveLength(0);
  });

  it("cuts no slice of a thin token below the minimum", async () => {
    const { w, s } = await setup({}, [{ token: GOLD, weightBps: 10_000 }]);
    // The venue filled $1 and $10 costs too much there: the cut is what a slice needs, not the dollar that lands under the minimum.
    const venue = { source: "mock-venue", router: null, executable: true, amountOut: "1", priceImpactBps: 10, error: null };
    const t = app.store.getKv<Tradability>(`tradability:mock:${GOLD}`)!;
    const at = (size: number, impactBps: number, roundTripCostPct: number): Tradability["sizes"][number] => ({
      ...t.sizes[0]!,
      usd: size,
      status: impactBps > 300 ? "EXCESSIVE_PRICE_IMPACT" : "TRADABLE",
      buy: { ...venue, priceImpactBps: impactBps },
      roundTripCostPct,
    });
    app.store.setKv(`tradability:mock:${GOLD}`, { ...t, sizes: [at(1, 10, 0.2), at(10, 2_000, 40)] });
    await deposit(w, s, 5);
    expect(inUsd(executions(s).at(-1)!)).toBeCloseTo(1.05, 6);
    expect(potOf(s)).toBeCloseTo(3.95, 6);
  });

  it("a paused strategy keeps the money in its pot, and a closed one gives all of it back", async () => {
    const { w, s } = await setup();
    await deposit(w, s, 5);
    app.store.setStrategyEnabled(s.id, false);
    await settle(s);
    expect(potOf(s)).toBeCloseTo(0.6, 6);
    await api("POST", `/api/strategies/${s.id}/close`, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION });
    expect(app.store.openCredits(s.id)).toEqual([]);
    expect(app.store.getStrategy(s.id)!.lifecycle).toBe("archived");
    expect(await app.chains.mock.getBalance(w.address, mUSD)).toBe(usd(0.6));
  });

  it("changes nothing for a basket without such a token", async () => {
    const plain = [
      { token: A, weightBps: 9_300 },
      { token: B, weightBps: 700 },
    ];
    const { w, s } = await setup({}, plain);
    await deposit(w, s, 5);
    expect(spentOn(s).get(B)).toBeCloseTo(0.35, 6);
    expect(potOf(s)).toBeCloseTo(0, 6);
  });
});

describe("ordinaryRouteFills", () => {
  const NOW = "2026-12-22T12:00:00.000Z";
  type Size = Tradability["sizes"][number];
  const size = (usdSize: number, p: Partial<Size> & { impactBps?: number; source?: string } = {}): Size => ({
    usd: usdSize,
    amountIn: "1",
    status: "TRADABLE",
    reason: null,
    buy: { source: p.source ?? "jupiter-metis", router: null, executable: true, amountOut: "1", priceImpactBps: p.impactBps ?? 10, error: null },
    sell: null,
    alternatives: [],
    roundTripCostPct: 0.2,
    referenceDeviationPct: null,
    ...p,
  });
  const of = (sizes: Size[], checkedAt = NOW): Tradability => ({
    chain: "solana",
    token: "t",
    symbol: null,
    quoteAsset: "q",
    checkedAt,
    sizes,
    maxTradableUsd: null,
    status: "TRADABLE",
  });
  const fills = (t: Tradability | null, buy = 0.35) => ordinaryRouteFills(t, buy, 3, "jupiter-order", NOW);

  it("reads a covering size, and says it doesn't know rather than guess", () => {
    expect(fills(of([size(10)]))).toBe(true);
    expect(fills(of([size(0.35, { impactBps: 3_000 })]))).toBe(false);
    expect(fills(of([size(10, { status: "NO_BUY_ROUTE", buy: null, roundTripCostPct: null })]))).toBe(false);
    expect(fills(null)).toBeNull();
    expect(fills(of([size(10)], "2026-12-21T11:00:00.000Z"))).toBeNull();
    expect(fills(of([size(10, { status: "PROVIDER_UNAVAILABLE", buy: null, roundTripCostPct: null })]))).toBeNull();
    // An impact figure alone is the venue's own word.
    expect(fills(of([size(10, { roundTripCostPct: null })]))).toBeNull();
  });

  it("doesn't count what only the order venue filled, and counts a route quoted while the share market was closed", () => {
    expect(fills(of([size(1, { source: "jupiter-order" }), size(10, { source: "jupiter-order" })]))).toBe(false);
    expect(fills(of([size(10, { status: "MARKET_CLOSED" })]))).toBe(true);
  });

  it("a pool the order venue only beat is judged by what it paid: within this strategy's limit it fills the buy", () => {
    const beaten = (amountOut: string | null, roundTripCostPct: number | null = 0.2) => {
      const buy = { ...size(10).buy!, amountOut: "1000", source: "jupiter-order", priceImpactBps: 0 };
      const pool = { ...buy, source: "jupiter-metis", amountOut };
      return fills(of([size(10, { buy, alternatives: [pool], roundTripCostPct })]));
    };
    expect([beaten("975"), beaten("700"), beaten(null)]).toEqual([true, false, false]);
    // Without the venue's own way back there is no cost to count from: not known, never free.
    expect([beaten("975", null), beaten("700", null), beaten(null, null)]).toEqual([null, false, false]);
  });
});
