import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp, type App } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { LOOKED_SHARE, MEASURE_BUDGET, MeasureBudget, measureCost, providerOf } from "../../src/engine/liquidity-budget.ts";

// The measurer's share of each provider (ADR 0007): a pace per minute and a cap per day, kept across restarts.

let dir: string;
let app: App;
const T0 = Date.parse("2026-12-19T10:00:00Z");

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-liquidity-budget-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
});
afterEach(() => {
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("providers and cost", () => {
  it("names the provider a chain's quotes spend, and none for the simulator", () => {
    expect(providerOf("solana")).toBe("jupiter");
    expect(providerOf("ethereum")).toBe("evm");
    expect(providerOf("bsc")).toBe("evm");
    expect(providerOf("mock")).toBeNull();
  });

  it("costs a stock more than a coin per size, and Solana's quotes twice (Metis and the order venue)", () => {
    expect(measureCost("solana", false, 5)).toBe(25);
    expect(measureCost("solana", true, 5)).toBe(55);
    expect(measureCost("ethereum", false, 4)).toBe(12);
    expect(measureCost("ethereum", true, 4)).toBe(24);
  });
});

describe("pace", () => {
  it("keyless Jupiter: at most 30% of its 30 requests a minute; one measurement makes the next wait its share", () => {
    const b = new MeasureBudget(app.store, { jupiterKeyed: () => false });
    expect(MEASURE_BUDGET.jupiter.keyless.perMin).toBe(9);
    expect(b.waitMs("jupiter", 25, T0)).toBe(0);
    b.spend("jupiter", 27, T0);
    // 27 requests at 9 a minute: three minutes before the next.
    expect(b.waitMs("jupiter", 25, T0)).toBe(3 * 60_000);
    expect(b.waitMs("jupiter", 25, T0 + 3 * 60_000)).toBe(0);
    // EVM venues are another provider: not held up.
    expect(b.waitMs("evm", 12, T0)).toBe(0);
  });

  it("a Jupiter key scales the share up", () => {
    const b = new MeasureBudget(app.store, { jupiterKeyed: () => true });
    b.spend("jupiter", 36, T0);
    expect(b.waitMs("jupiter", 25, T0)).toBe(2 * 60_000); // 36 at 18 a minute
    expect(MEASURE_BUDGET.jupiter.keyed.perMin).toBeGreaterThan(MEASURE_BUDGET.jupiter.keyless.perMin);
    expect(MEASURE_BUDGET.jupiter.keyed.perDay).toBeGreaterThan(MEASURE_BUDGET.jupiter.keyless.perDay);
  });

  it("Uniswap and Kyber: at most 20 requests a minute", () => {
    const b = new MeasureBudget(app.store, { jupiterKeyed: () => false });
    b.spend("evm", 40, T0);
    expect(b.waitMs("evm", 12, T0)).toBe(2 * 60_000);
  });
});

describe("daily cap", () => {
  it("stops a provider for the rest of the UTC day once its cap would be passed, and starts again the next day", () => {
    const b = new MeasureBudget(app.store, { jupiterKeyed: () => false });
    const cap = MEASURE_BUDGET.jupiter.keyless.perDay;
    b.spend("jupiter", cap - 10, T0);
    const later = T0 + 12 * 60 * 60_000; // 22:00 UTC, the pace long past
    const midnight = Date.parse("2026-12-20T00:00:00Z");
    expect(b.waitMs("jupiter", 9, later)).toBe(0);
    expect(b.waitMs("jupiter", 25, later)).toBe(midnight - later);
    expect(b.waitMs("jupiter", 25, midnight)).toBe(0);
  });

  it("a look stops short of the cap: the rest of the day is kept for baskets and tokens about to be bought", () => {
    const b = new MeasureBudget(app.store, { jupiterKeyed: () => false });
    const { perDay } = MEASURE_BUDGET.evm;
    b.spend("evm", perDay * LOOKED_SHARE, T0);
    const later = T0 + 12 * 60 * 60_000;
    expect(b.waitMs("evm", 30, later, { looked: true })).toBe(Date.parse("2026-12-20T00:00:00Z") - later);
    expect(b.waitMs("evm", 30, later)).toBe(0);
    expect(perDay * (1 - LOOKED_SHARE)).toBeGreaterThanOrEqual(1_200);
  });

  it("is kept across a restart", () => {
    new MeasureBudget(app.store, { jupiterKeyed: () => false }).spend("evm", 40, T0);
    const again = new MeasureBudget(app.store, { jupiterKeyed: () => false });
    expect(again.waitMs("evm", 12, T0)).toBe(2 * 60_000);
    expect(again.usedToday("evm", T0)).toBe(40);
  });
});
