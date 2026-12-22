import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSE_CONFIRMATION, NATIVE, ordinaryRouteFills, type Strategy, type StrategyReadiness, type Tradability, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_NATIVE_PRICE_USD, MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import type { ExecutionRow } from "../src/db/store.ts";
import { venueMinimum } from "../src/engine/venue-minimum.ts";
import { BOOK_KEY } from "../src/engine/address-book.ts";

/**
 * Ondo on Solana, on the simulator: two stocks whose pools are too thin for any buy and whose only venue takes no order under $1, next to
 * three tokens that fill at any size, bought from weekly deposits of $3 to $10 (docs/adr/0013-a-slice-waits-for-its-venues-minimum.md).
 */
const address = (n: number) => `0x00000000000000000000000000000000000002${n.toString(16).padStart(2, "0")}`;
const [GOLD, OIL, A, B, C] = [1, 2, 3, 4, 5].map(address) as [string, string, string, string, string];
for (const [i, a] of [GOLD, OIL, A, B, C].entries()) MOCK_TOKENS.push({ address: a, symbol: `mV${i}`, name: `Mock ${i}`, decimals: 8, priceUsd: 20 + i });
const mUSD = MOCK_TOKENS[0]!.address;
/** A second coin deposits arrive in: every coin of the pot is a swap of its own. */
const EUR = address(6);
MOCK_TOKENS.push({ address: EUR, symbol: "mEUR", name: "Mock Euro", decimals: 6, priceUsd: 1 });
const COLD = `0x${"cd".repeat(20)}`;
const usd = (n: number) => BigInt(Math.round(n * 1e6));
const coin = (n: number) => BigInt(Math.round((n / MOCK_NATIVE_PRICE_USD) * 1e18));
const WEIGHTS = [
  { token: GOLD, weightBps: 700 },
  { token: OIL, weightBps: 500 },
  { token: A, weightBps: 4_000 },
  { token: B, weightBps: 2_800 },
  { token: C, weightBps: 2_000 },
];

let app: App;
let server: FastifyInstance;
let dir = "";
let seq = 0;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-venue-min-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  expect((await server.inject({ method: "POST", url: "/api/vault/init", payload: { password: "correct horse battery staple" } })).statusCode).toBe(200);
  app.store.setKv(BOOK_KEY, [{ id: randomUUID(), chain: "mock", address: COLD, label: "Cold", createdAt: new Date().toISOString() }]);
});
afterAll(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  for (const other of app.store.listStrategies()) app.store.setStrategyEnabled(other.id, false);
  const mock = app.chains.mock;
  mock.venueDepthUsd = 50_000_000;
  mock.venueMinBuyUsd = 1;
  for (const t of [GOLD, OIL]) {
    app.executor.health.recordSuccess("mock", t);
    for (const from of [mUSD, EUR]) mock.pairDepthUsd.set(`${from}>${t}`, 0.5);
    measured(t, 0.35, false);
  }
  vi.spyOn(mock, "estimateSwapFee").mockResolvedValue(coin(0.0008));
  vi.spyOn(mock, "estimateApprovalFee").mockResolvedValue(0n);
});
afterEach(() => {
  vi.restoreAllMocks();
  app.chains.mock.venueDepthUsd = null;
  app.chains.mock.venueMinBuyUsd = null;
  app.chains.mock.pairDepthUsd.clear();
});

/** What the pools last said about a buy of `size` dollars. */
function measured(token: string, size: number, fills: boolean, checkedAt = new Date().toISOString()): void {
  const venue = { source: "mock", router: null, executable: true, amountOut: "1", priceImpactBps: fills ? 10 : 3_000, error: null };
  app.store.setKv(`tradability:mock:${token}`, {
    chain: "mock",
    token,
    symbol: null,
    quoteAsset: mUSD,
    checkedAt,
    sizes: [
      {
        usd: size,
        amountIn: "1",
        status: fills ? "TRADABLE" : "EXCESSIVE_PRICE_IMPACT",
        reason: null,
        buy: venue,
        sell: venue,
        alternatives: [],
        roundTripCostPct: fills ? 0.2 : 60,
        referenceDeviationPct: null,
      },
    ],
    maxTradableUsd: fills ? size : null,
    status: fills ? "TRADABLE" : "EXCESSIVE_PRICE_IMPACT",
  } satisfies Tradability);
}
const unmeasured = (token: string) => app.store.db.prepare("DELETE FROM settings WHERE key = ?").run(`tradability:mock:${token}`);

async function api<T>(method: "GET" | "POST" | "PATCH", url: string, payload?: unknown): Promise<T> {
  const res = await server.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
  expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
  return res.json() as T;
}

async function setup(patch: Record<string, unknown> = {}, items = WEIGHTS): Promise<{ w: Wallet; s: Strategy; input: object }> {
  const w = await api<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: `W${++seq}` });
  app.chains.mock.injectDeposit(w.address, NATIVE, 10n ** 18n);
  await app.monitor.tick("mock");
  const basket = await api<{ id: string }>("POST", "/api/baskets", { name: `B${seq}`, chain: "mock", items });
  for (const token of [GOLD, OIL])
    app.store.setTokenStock("mock", token, {
      provider: "ondo",
      ticker: "SLV",
      isin: null,
      halted: false,
      multiplier: 1,
      referencePriceUsd: null,
      referenceAt: null,
    });
  const input = {
    name: `S${seq}`,
    enabled: true,
    walletId: w.id,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.id },
    schedule: { mode: "per_deposit" },
    catchUpBps: 0,
    maxAssetsPerBuy: "all",
    executionMode: "instant",
    pricingPolicy: "ANY_TIME_DEX",
    stockRules: { tradingHours: "any", maxPremiumPct: null, closedMarket: "wait" },
    maxPriceImpactBps: 300,
    ...patch,
  };
  const s = await api<Strategy>("POST", "/api/strategies", input);
  return { w, s, input };
}

const executions = (s: Strategy) =>
  app.store
    .listExecutions({ limit: 5_000, offset: 0 })
    .items.filter((e) => e.strategyId === s.id && e.kind === "auto_buy")
    .map((e) => app.store.getExecution(e.id)!);
const inUsd = (e: ExecutionRow) => Number(e.amountIn) / 1e6;
const keptFor = (s: Strategy, token: string) =>
  app.store
    .openCredits(s.id)
    .filter((c) => c.reservedFor === token)
    .reduce((sum, c) => sum + Number(c.amount) / 1e6, 0);
const potOf = (s: Strategy) => app.store.openCredits(s.id).reduce((sum, c) => sum + Number(c.amount) / 1e6, 0);
const spentOn = (s: Strategy) => {
  const out = new Map<string, number>();
  for (const e of executions(s)) if (e.status === "confirmed") out.set(e.assetOut!, (out.get(e.assetOut!) ?? 0) + inUsd(e));
  return out;
};

/** What each coin still holds, kept for a token or free. */
const idle = (s: Strategy, asset: string, token: string | null) =>
  app.store
    .openCredits(s.id)
    .filter((c) => c.asset === asset && c.reservedFor === token)
    .reduce((sum, c) => sum + Number(c.amount) / 1e6, 0);

/** Runs the engine until it has nothing left to do: the batch, its buys, then what the kept money makes up. */
async function settle(s: Strategy): Promise<void> {
  for (let round = 0; round < 4; round++) {
    await app.scheduler.tick();
    for (const e of executions(s)) if (["pending", "quoted", "simulated", "signed", "submitted"].includes(e.status)) await app.executor.drive(e.id);
  }
}
async function deposit(w: Wallet, s: Strategy, amount: number, asset = mUSD): Promise<void> {
  app.chains.mock.injectDeposit(w.address, asset, usd(amount));
  await app.monitor.tick("mock");
  await settle(s);
}

const WEEKLY = [5, 3, 10, 4, 7, 3, 8, 6, 3, 9, 5, 4, 10, 3, 6, 7];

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

  describe("a rotation, its limits and edits of its baskets", () => {
    const basketOf = (name: string, items: { token: string; weightBps: number; chain?: string }[]) =>
      api<{ id: string }>("POST", "/api/baskets", { name: `${name}${++seq}`, chain: "mock", items });
    const put = async (id: string, items: { token: string; weightBps: number }[]) => {
      const res = await server.inject({ method: "PUT", url: `/api/baskets/${id}`, payload: { name: "Edited", chain: "mock", items } });
      expect(res.statusCode, res.body).toBe(200);
    };
    const rotation = (ids: string[], anchor: string) => ({ allocation: { mode: "rotation", period: "day", basketIds: ids, anchor } });
    const NOON = "2026-12-21T12:00:00Z";
    const day = (n: number) => vi.setSystemTime(Date.parse(NOON) + n * 86_400_000);
    /** Makes what is kept for a token enough for a buy, with the coins to back it. */
    const fill = async (w: Wallet, s: Strategy, token: string, amount: number) => {
      app.chains.mock.injectDeposit(w.address, mUSD, usd(amount));
      await app.monitor.tick("mock");
      app.store.db.prepare("DELETE FROM credits WHERE strategy_id = ? AND batch_id IS NULL AND reserved_for IS NULL").run(s.id);
      const c = app.store.openCredits(s.id).find((x) => x.reservedFor === token)!;
      app.store.db.prepare("UPDATE credits SET amount = ? WHERE id = ?").run(usd(amount).toString(), c.id);
    };
    beforeEach(() => void vi.useFakeTimers({ now: Date.parse(NOON), toFake: ["Date"] }));
    afterEach(() => void vi.useRealTimers());

    it("never buys a token taken out of another basket while the plan was being made; its money is free at once", async () => {
      const [a, b] = [await basketOf("A", [{ token: C, weightBps: 10_000 }]), await basketOf("B", WEIGHTS)];
      const { w, s } = await setup(rotation([b.id, a.id], "2026-12-21T00:00:00.000Z"));
      await deposit(w, s, 5);
      day(1);
      await fill(w, s, GOLD, 1.2);
      const fee = vi.spyOn(app.chains.mock, "estimateSwapFee");
      let edited = false;
      fee.mockImplementation(async () => {
        if (!edited) {
          edited = true;
          await put(b.id, [{ token: A, weightBps: 10_000 }]);
        }
        return coin(0.0008);
      });
      await settle(s);
      expect(edited).toBe(true);
      expect(executions(s).filter((e) => e.assetOut === GOLD)).toEqual([]);
      expect(keptFor(s, GOLD)).toBe(0);
      expect((spentOn(s).get(C) ?? 0) + potOf(s)).toBeGreaterThan(1.2);
    });

    it("holds the number of tokens in a batch to the limit, kept money included; the rest follows in later batches", async () => {
      const [a, b] = [
        await basketOf("A", [{ token: C, weightBps: 10_000 }]),
        await basketOf("B", [
          { token: A, weightBps: 6_000 },
          { token: GOLD, weightBps: 2_000 },
          { token: OIL, weightBps: 2_000 },
        ]),
      ];
      const { w, s, input } = await setup(rotation([b.id, a.id], "2026-12-21T00:00:00.000Z"));
      await deposit(w, s, 3);
      const put = await server.inject({ method: "PUT", url: `/api/strategies/${s.id}`, payload: { ...input, maxAssetsPerBuy: 1 } });
      expect(put.statusCode, put.body).toBe(200);
      expect(keptFor(s, GOLD)).toBeCloseTo(0.6, 4);
      day(1);
      for (const t of [GOLD, OIL]) measured(t, 0.35, false);
      await fill(w, s, GOLD, 1.2);
      await fill(w, s, OIL, 1.2);
      await deposit(w, s, 3);
      const perBatch = new Map<string, Set<string>>();
      for (const e of executions(s)) perBatch.set(e.batchId!, (perBatch.get(e.batchId!) ?? new Set()).add(e.assetOut!));
      expect([...perBatch.values()].map((t) => t.size).sort()).toEqual([1, 1, 1, 1]);
      expect(potOf(s)).toBeCloseTo(0, 4);
    });

    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8])
      it(`loses, freezes and overspends nothing through random edits, days and limits (${seed})`, async () => {
        let x = seed * 104_729;
        const random = () => {
          x = (x * 48_271) % 2_147_483_647;
          return x / 2_147_483_647;
        };
        const pick = <T>(from: readonly T[]) => from[Math.floor(random() * from.length)]!;
        const mix = () => {
          const tokens = [GOLD, OIL, A, B, C].filter(() => random() < 0.6);
          if (tokens.length === 0) tokens.push(GOLD);
          const share = Math.floor(10_000 / tokens.length / 2);
          return tokens.map((token, n) => ({ token, weightBps: n ? share : 10_000 - share * (tokens.length - 1) }));
        };
        const now = new Map<string, string[]>();
        const ids: string[] = [];
        for (const name of ["X", "Y", "Z"]) {
          const items = mix();
          const { id } = await basketOf(name, items);
          ids.push(id);
          now.set(
            id,
            items.map((i) => i.token),
          );
        }
        const edit = async () => {
          const [id, items] = [pick(ids), mix()];
          await put(id, items);
          now.set(
            id,
            items.map((i) => i.token),
          );
        };
        const limits = { maxAssetsPerBuy: pick([1, 1, 2, "auto", "all"] as const), maxTradeUsd: pick([null, 3, 6]), dailyCapUsd: pick([null, 5, 9]) };
        const { w, s } = await setup({
          ...rotation(ids, "2026-12-21T00:00:00.000Z"),
          ...limits,
          triggerAssets: [mUSD, EUR],
          executionMode: pick(["instant", "adaptive"]),
          catchUpBps: pick([0, 5_000]),
        });
        // An edit that lands in the middle of planning: the fee is asked for after the pot was read.
        let landsMidPlan = false;
        vi.spyOn(app.chains.mock, "estimateSwapFee").mockImplementation(async () => {
          if (landsMidPlan) {
            landsMidPlan = false;
            await edit();
          }
          return coin(0.0008);
        });
        let total = 0;
        const seen = new Set<string>();
        const check = (at: string) => {
          const listed = new Set([...now.values()].flat());
          const all = executions(s);
          for (const e of all)
            if (e.status === "confirmed" && !seen.has(e.id)) {
              seen.add(e.id);
              expect(listed.has(e.assetOut!), `${at}: bought ${e.assetOut}, in no basket`).toBe(true);
            }
          const active = all.filter((e) => !["confirmed", "failed", "skipped", "cancelled"].includes(e.status)).reduce((n, e) => n + inUsd(e), 0);
          expect([...spentOn(s).values()].reduce((a, b) => a + b, 0) + active + potOf(s), `${at}: all the money`).toBeCloseTo(total, 3);
          const tokens = new Map<string, Set<string>>();
          for (const e of all) tokens.set(e.batchId!, (tokens.get(e.batchId!) ?? new Set()).add(e.assetOut!));
          if (typeof limits.maxAssetsPerBuy === "number")
            for (const t of tokens.values()) expect(t.size, `${at}: tokens in a batch`).toBeLessThanOrEqual(limits.maxAssetsPerBuy);
          if (limits.maxTradeUsd !== null) for (const e of all) expect(e.usdValue ?? 0, `${at}: a trade`).toBeLessThanOrEqual(limits.maxTradeUsd + 1e-6);
          if (limits.dailyCapUsd !== null) expect(app.store.spentTodayUsd(s.id), `${at}: the day`).toBeLessThanOrEqual(limits.dailyCapUsd + 1e-6);
        };
        const work = async (at: string) => {
          for (const t of [GOLD, OIL]) measured(t, 0.35, false);
          await app.monitor.tick("mock");
          for (let round = 0; round < 4; round++) {
            await app.scheduler.tick();
            for (const e of executions(s)) if (["pending", "quoted", "simulated", "signed", "submitted"].includes(e.status)) await app.executor.drive(e.id);
            check(`${at}, round ${round}`);
          }
        };
        for (let n = 0; n < 16; n++) {
          day(n);
          if (random() < 0.3) await edit();
          landsMidPlan = random() < 0.4;
          for (const asset of [mUSD, EUR]) {
            if (random() < 0.4) continue;
            const amount = Math.round((0.5 + random() ** 2 * 9) * 100) / 100;
            app.chains.mock.injectDeposit(w.address, asset, usd(amount));
            total += amount;
          }
          await work(`day ${n}`);
        }
        // Without deposits every limit lets the rest through in time: only what is under a smallest order stays.
        landsMidPlan = false;
        for (let n = 16; n < 60; n++) {
          day(n);
          await work(`day ${n}`);
        }
        const listed = new Set([...now.values()].flat());
        const open = app.store.openCredits(s.id);
        expect(open.filter((c) => c.reservedFor !== null && !listed.has(c.reservedFor))).toEqual([]);
        for (const asset of [mUSD, EUR]) for (const token of [GOLD, OIL]) expect(idle(s, asset, token), `${asset} kept for ${token}`).toBeLessThan(1.06);
        expect(potOf(s)).toBeLessThan(4 * 1.05 + 0.3);
      });
  });

  it("a refusal counts for the size and the limit it was judged by, and a premium says nothing about the route", async () => {
    const { s } = await setup();
    const row = app.store.getStrategy(s.id)!;
    const needs = (buyUsd: number) =>
      venueMinimum({ store: app.store, driver: app.chains.mock, health: app.executor.health }, row, GOLD, buyUsd)?.needUsd ?? null;
    const refused = (code: string, buyUsd: number, limit: number) =>
      app.executor.health.recordFailure("mock", GOLD, {
        code,
        class: "market",
        reason: "test",
        detail: { buyUsd, ...(code === "no_route" ? {} : { limitHit: { kind: "price_impact", measured: 40, limit, unit: "pct" } }) },
      });
    unmeasured(GOLD);
    expect(needs(0.35)).toBeNull();
    refused("premium", 0.35, 3);
    expect(needs(0.35)).toBeNull();
    refused("price_impact", 0.35, 3);
    expect(needs(0.35)).toBe(1.05);
    expect(needs(0.6)).toBe(1.05);
    // A smaller buy, or one under a stricter limit than ours, was never refused.
    refused("price_impact", 0.9, 3);
    expect(needs(0.35)).toBeNull();
    refused("price_impact", 0.35, 0.5);
    expect(needs(0.35)).toBeNull();
    refused("no_route", 0.35, 0);
    expect(needs(0.35)).toBe(1.05);
  });

  it("waits for the next UTC day when what is left of the daily cap is under the minimum, and sets no token aside", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-21T12:00:00Z"), toFake: ["Date"] });
    try {
      for (const known of [true, false]) {
        const { w, s } = await setup({ dailyCapUsd: 10 }, [{ token: GOLD, weightBps: 10_000 }]);
        await deposit(w, s, 9.4);
        if (known) measured(GOLD, 0.35, false);
        else unmeasured(GOLD);
        await deposit(w, s, 3); // with $0.60 of the cap left
        expect(spentOn(s).get(GOLD)).toBeCloseTo(9.4, 3);
        expect(app.executor.health.get("mock", GOLD)?.state ?? "available").toBe("available");
        expect(potOf(s)).toBeCloseTo(3, 3);
        await settle(s);
        expect(executions(s)).toHaveLength(2);
        vi.setSystemTime(Date.now() + 86_400_000);
        await settle(s);
        expect(spentOn(s).get(GOLD)).toBeCloseTo(12.4, 3);
      }
    } finally {
      vi.useRealTimers();
    }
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
