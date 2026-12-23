import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Strategy, Wallet } from "@diversify/shared";
import { venueMinimum } from "../src/engine/venue-minimum.ts";
import {
  GOLD,
  OIL,
  A,
  B,
  C,
  mUSD,
  EUR,
  usd,
  coin,
  WEIGHTS,
  app,
  server,
  nextSeq,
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
} from "./venue-minimum.setup.ts";

// Venue minimums under rotation, limits and edits of the baskets; the app is venue-minimum.setup.ts.

describe("a token whose only venue takes no order under $1", () => {
  describe("a rotation, its limits and edits of its baskets", () => {
    const basketOf = (name: string, items: { token: string; weightBps: number; chain?: string }[]) =>
      api<{ id: string }>("POST", "/api/baskets", { name: `${name}${nextSeq()}`, chain: "mock", items });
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
});
