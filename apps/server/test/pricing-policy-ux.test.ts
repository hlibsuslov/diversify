import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  marketPhaseAt,
  nextMarketPhaseChange,
  nextPolicyBuy,
  policyBuyMode,
  usOvernightAt,
  type MarketStatus,
  type PricingPolicy,
  type PricingPolicyApplyResult,
  type ReferenceCoverage,
  type Strategy,
  type Token,
} from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import type { SwapQuote } from "../src/chains/types.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { openDb } from "../src/db/db.ts";
import { Store, type AssetStatusRow, type StrategyRow } from "../src/db/store.ts";
import { AssetHealth, holdApplies } from "../src/engine/asset-health.ts";
import { checkQuote, smallBuyMinimum } from "../src/engine/buy-checks.ts";
import { NO_EXTENDED_SOURCE } from "../src/tokens/pricing-check.ts";
import { stockBuyWindow } from "../src/engine/pricing-policy.ts";
import type { PriceService } from "../src/engine/prices.ts";
import type { TokenCatalog } from "../src/tokens/catalog.ts";
import { ReferencePriceService, type ReferenceProvider } from "../src/tokens/reference-prices.ts";

/**
 * The pricing policy as a first-class choice: the overnight session and the windows each policy buys in, the issuer's overnight
 * quote, holds read against each strategy's own rules (and released when they change), the small-buy floor, the last-close guard,
 * the owner's default policy and applying a policy to existing strategies. Every moment is a fixed instant.
 */

const at = (iso: string) => new Date(iso);
const ALL: ReferenceCoverage = { regular: 1, extended: 1, overnight: 1 };
const SESSION_ONLY: ReferenceCoverage = { regular: 1, extended: 0, overnight: 0 };

describe("the overnight session", () => {
  it("runs 20:00 to 04:00 New York into a trading day: Sunday to Thursday nights, not into a weekend or a holiday", () => {
    expect(usOvernightAt(at("2026-12-16T03:00:00Z"))).toBe(true); // Tuesday 22:00, into Wednesday
    expect(usOvernightAt(at("2026-12-16T08:59:00Z"))).toBe(true); // Wednesday 03:59
    expect(usOvernightAt(at("2026-12-16T09:00:00Z"))).toBe(false); // 04:00: pre-market
    expect(usOvernightAt(at("2026-12-19T02:00:00Z"))).toBe(false); // Friday 21:00, into Saturday
    expect(usOvernightAt(at("2026-12-20T15:00:00Z"))).toBe(false); // Sunday afternoon
    expect(usOvernightAt(at("2026-12-21T01:00:00Z"))).toBe(true); // Sunday 20:00, into Monday
    expect(usOvernightAt(at("2026-12-25T02:00:00Z"))).toBe(false); // Christmas Eve 21:00, into Christmas
    expect(usOvernightAt(at("2026-12-24T23:00:00Z"))).toBe(false); // Christmas Eve 18:00: after the early after-hours, before the night
  });

  it("is its own market phase, and the next change of phase is found to the minute", () => {
    expect(marketPhaseAt(at("2026-12-16T03:00:00Z"))).toBe("overnight");
    expect(marketPhaseAt(at("2026-12-16T12:00:00Z"))).toBe("pre");
    expect(marketPhaseAt(at("2026-12-19T15:00:00Z"))).toBe("closed");
    expect(nextMarketPhaseChange(at("2026-12-19T15:00:00Z")).toISOString()).toBe("2026-12-21T01:00:00.000Z");
    expect(nextMarketPhaseChange(at("2026-12-16T03:00:00Z")).toISOString()).toBe("2026-12-16T09:00:00.000Z");
    expect(nextMarketPhaseChange(at("2026-12-16T15:00:00Z")).toISOString()).toBe("2026-12-16T21:00:00.000Z");
  });
});

describe("when each policy buys", () => {
  const phases = ["pre", "regular", "post", "overnight", "closed"] as const;
  const modes = (policy: PricingPolicy, c: ReferenceCoverage) => phases.map((p) => policyBuyMode(policy, p, c));

  it("with the issuer's 24/5 quote configured", () => {
    expect(modes("ANY_TIME_DEX", ALL)).toEqual(["reference", "reference", "reference", "reference", "dex"]);
    expect(modes("STRICT_MARKET_HOURS", ALL)).toEqual(["waits", "reference", "waits", "waits", "waits"]);
    expect(modes("EXTENDED_HOURS", ALL)).toEqual(["reference", "reference", "reference", "waits", "waits"]);
    expect(modes("ADAPTIVE", ALL)).toEqual(["waits", "reference", "waits", "waits", "waits"]);
    expect(modes("TWENTY_FOUR_SEVEN_VERIFIED", ALL)).toEqual(["reference", "reference", "reference", "reference", "waits"]);
  });

  it("with sources for the regular session only: extended hours is the strict policy, ANY_TIME_DEX buys at the DEX price outside it", () => {
    expect(modes("ANY_TIME_DEX", SESSION_ONLY)).toEqual(["dex", "reference", "dex", "dex", "dex"]);
    expect(modes("EXTENDED_HOURS", SESSION_ONLY)).toEqual(modes("STRICT_MARKET_HOURS", SESSION_ONLY));
    expect(modes("ADAPTIVE", { regular: 2, extended: 2, overnight: 0 })).toEqual(["reference", "reference", "reference", "waits", "waits"]);
  });

  it("says when the next stock buy may run: now, or the first minute of the policy's next window", () => {
    const saturday = at("2026-12-19T15:00:00Z");
    expect(nextPolicyBuy("ANY_TIME_DEX", saturday, ALL)).toEqual({ now: true, mode: "dex", phase: "closed" });
    expect(nextPolicyBuy("STRICT_MARKET_HOURS", saturday, ALL)).toMatchObject({ now: false, at: at("2026-12-21T14:30:00Z") });
    expect(nextPolicyBuy("EXTENDED_HOURS", saturday, ALL)).toMatchObject({ now: false, at: at("2026-12-21T09:00:00Z") });
    expect(nextPolicyBuy("TWENTY_FOUR_SEVEN_VERIFIED", saturday, ALL)).toMatchObject({ now: false, at: at("2026-12-21T01:00:00Z") });
    expect(stockBuyWindow("EXTENDED_HOURS", saturday, SESSION_ONLY)).toEqual({
      policy: "EXTENDED_HOURS",
      phase: "closed",
      mode: "waits",
      nextAt: "2026-12-21T14:30:00.000Z",
      note: NO_EXTENDED_SOURCE,
    });
    expect(stockBuyWindow("ANY_TIME_DEX", at("2026-12-16T15:00:00Z"), ALL)).toMatchObject({ mode: "reference", nextAt: null, note: null });
  });
});

describe("the issuer's quote overnight", () => {
  const token = {
    chain: "solana",
    address: "INTUxMint1111111111111111111111111111111111",
    symbol: "INTUx",
    decimals: 8,
    assetClass: "stock",
    stock: { provider: "xstocks", ticker: "INTU", isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null },
  } as unknown as Token;
  let price = 600;
  let now = Date.parse("2026-12-16T20:55:00Z"); // Wednesday 15:55 New York
  const issuer: ReferenceProvider = {
    id: "xstocks",
    label: "issuer",
    configured: true,
    extendedHours: true,
    overnight: true,
    supports: () => true,
    fetch: async () => ({ priceUsd: price, quoteTime: null, confidencePct: null }),
  };
  let store: Store;
  beforeEach(() => {
    store = new Store(openDb(":memory:"));
    price = 600;
    now = Date.parse("2026-12-16T20:55:00Z");
  });
  const service = () => new ReferencePriceService(store, [issuer], { now: () => now, random: () => 0.5 });

  it("counts only while it moves away from the session's last quote: an unchanged quote overnight is the close", async () => {
    const refs = service();
    expect(await refs.check(token, { policy: "TWENTY_FOUR_SEVEN_VERIFIED" })).toMatchObject({ ok: true });
    now = Date.parse("2026-12-17T03:00:00Z"); // 22:00 New York, overnight
    refs.clearCache();
    const still = await refs.check(token, { policy: "TWENTY_FOUR_SEVEN_VERIFIED" });
    expect(still).toMatchObject({ ok: false, code: "session_closed", check: "market_session" });
    expect(still.ok ? null : still.reason).toMatch(/not moved since the session closed/);
    // Open by the calendar: looked at again after the usual wait, not at once and not at the next open.
    expect(still).not.toHaveProperty("untilMs");
    price = 603.5;
    refs.clearCache();
    expect(await refs.check(token, { policy: "TWENTY_FOUR_SEVEN_VERIFIED" })).toMatchObject({ ok: true, quote: { priceUsd: 603.5, source: "xstocks" } });
  });

  it("is never taken without a session quote to compare with, nor by a policy that buys only in the session", async () => {
    now = Date.parse("2026-12-17T03:00:00Z");
    expect(await service().check(token, { policy: "TWENTY_FOUR_SEVEN_VERIFIED" })).toMatchObject({ ok: false, code: "session_closed" });
    const refs = service();
    now = Date.parse("2026-12-16T20:55:00Z");
    await refs.check(token, {});
    now = Date.parse("2026-12-17T03:00:00Z");
    price = 610;
    refs.clearCache();
    // The first read of the night only notes where the quote stands; the second, a minute on, sees it move.
    expect(await refs.check(token, { policy: "STRICT_MARKET_HOURS" })).toMatchObject({ ok: false });
    now += 61_000;
    price = 611;
    refs.clearCache();
    expect(await refs.check(token, { policy: "STRICT_MARKET_HOURS" })).toMatchObject({ ok: true }); // a price exists; the time gate is the scheduler's
    expect(refs.coverage()).toEqual({ regular: 1, extended: 1, overnight: 1 });
  });

  it("an after-hours close that differs from the last session read, then freezes, is not a current price", async () => {
    const refs = service();
    await refs.check(token, {}); // 15:55 in the session: $600
    // The after-hours close is $600.10 and the issuer stops there. At 02:00 it still says $600.10.
    now = Date.parse("2026-12-17T07:00:00Z");
    price = 600.1;
    refs.clearCache();
    expect(await refs.check(token, { policy: "TWENTY_FOUR_SEVEN_VERIFIED" })).toMatchObject({ ok: false, code: "session_closed" });
    now += 10 * 60_000;
    refs.clearCache();
    expect(await refs.check(token, { policy: "TWENTY_FOUR_SEVEN_VERIFIED" })).toMatchObject({ ok: false, code: "session_closed" });
    // It moves: current. It stops for more than five minutes: no longer.
    now += 60_000;
    price = 598.4;
    refs.clearCache();
    expect(await refs.check(token, { policy: "TWENTY_FOUR_SEVEN_VERIFIED" })).toMatchObject({ ok: true, quote: { priceUsd: 598.4 } });
    now += 6 * 60_000;
    refs.clearCache();
    expect(await refs.check(token, { policy: "TWENTY_FOUR_SEVEN_VERIFIED" })).toMatchObject({ ok: false });
  });
});

describe("holds read against each strategy's own rules", () => {
  const hold = (reasonCode: string, detail: AssetStatusRow["detail"] = null): AssetStatusRow => ({
    chain: "solana",
    asset: "T",
    state: "unavailable",
    reasonCode,
    reason: reasonCode,
    errorClass: "market",
    failures: 1,
    nextCheckAt: Date.now() + 3_600_000,
    lastFailureAt: null,
    lastSuccessAt: null,
    updatedAt: new Date().toISOString(),
    detail,
  });
  const rules = (pricingPolicy: PricingPolicy, maxPremiumPct: number | null = 2, maxLastClosePremiumPct: number | null = null) => ({
    pricingPolicy,
    stockRules: { maxPremiumPct, maxLastClosePremiumPct },
  });

  it("no share price or a closed session holds back every policy but the one that buys at the DEX price", () => {
    for (const code of ["session_closed", "no_reference_price"]) {
      expect(holdApplies(hold(code), rules("ANY_TIME_DEX"))).toBe(false);
      expect(holdApplies(hold(code), rules("STRICT_MARKET_HOURS"))).toBe(true);
      expect(holdApplies(hold(code), rules("TWENTY_FOUR_SEVEN_VERIFIED"))).toBe(true);
      expect(holdApplies(hold(code), null)).toBe(true);
    }
    // Reasons of the token itself hold back everyone.
    expect(holdApplies(hold("no_route"), rules("ANY_TIME_DEX"))).toBe(true);
    expect(holdApplies(hold("reference_diverged"), rules("ANY_TIME_DEX"))).toBe(true);
  });

  it("a premium holds back only the strategies whose limit it is over (IBMx 3.2%: 2% waits, 4% buys)", () => {
    const ibm = hold("premium", { premiumPct: 3.2 });
    expect(holdApplies(ibm, rules("ANY_TIME_DEX", 2))).toBe(true);
    expect(holdApplies(ibm, rules("ANY_TIME_DEX", 4))).toBe(false);
    expect(holdApplies(ibm, rules("STRICT_MARKET_HOURS", null))).toBe(false);
    // A hold from before the premium was kept with it: applies (released when the limit changes).
    expect(holdApplies(hold("premium"), rules("ANY_TIME_DEX", 4))).toBe(true);
    const overClose = hold("last_close_premium", { premiumPct: 6 });
    expect(holdApplies(overClose, rules("ANY_TIME_DEX", 2, 5))).toBe(true);
    expect(holdApplies(overClose, rules("ANY_TIME_DEX", 2, 8))).toBe(false);
    expect(holdApplies(overClose, rules("TWENTY_FOUR_SEVEN_VERIFIED", 2, 5))).toBe(false);
  });

  it("release ends only the holds of the reasons named, at once", () => {
    const store = new Store(openDb(":memory:"));
    const health = new AssetHealth(store, () => 0.5);
    health.recordFailure("solana", "A", { code: "session_closed", class: "market", reason: "closed", untilMs: Date.now() + 86_400_000 });
    health.recordFailure("solana", "B", { code: "no_route", class: "asset", reason: "no route" });
    expect(health.release("solana", ["A", "B", "C"], new Set(["session_closed"]))).toEqual(["A"]);
    expect(health.blocked("solana", "A")).toBeNull();
    // Its failures stay: a token that fails again waits as long as before (a limit toggled back and forth can't wear it down).
    expect(store.getAssetStatus("solana", "A")).toMatchObject({ failures: 1, reasonCode: "session_closed" });
    expect(health.blocked("solana", "B")).not.toBeNull();
  });
});

describe("the buy check: small buys and the last-close guard", () => {
  const token = {
    chain: "ethereum",
    address: "0x1",
    symbol: "IBMx",
    decimals: 18,
    assetClass: "stock",
    stock: { provider: "xstocks", ticker: "IBM", isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null },
  } as unknown as Token;
  const quote = { dex: "uniswap-v3", expectedOut: 10n ** 18n, priceImpactBps: 0, liquidityUsd: null } as unknown as SwapQuote;
  const strategy = (pricingPolicy: PricingPolicy, rules: Partial<StrategyRow["stockRules"]> = {}) =>
    ({ pricingPolicy, stockRules: { tradingHours: "any", maxPremiumPct: 2, closedMarket: "wait", maxLastClosePremiumPct: null, ...rules } }) as StrategyRow;
  const run = (s: StrategyRow, catalog: Partial<TokenCatalog>) =>
    checkQuote(
      { prices: { limitValueUsd: async () => null, inConflict: () => false } as unknown as PriceService, catalog: catalog as TokenCatalog },
      { chain: "ethereum", quote, usdIn: 100, token, strategy: s, maxImpactBps: 300, minLiquidityUsd: null },
    );

  it("works out the smallest buy a fixed route cost lets through, only where the shortfall looks like one (Vx: $0.39 for $0.44)", () => {
    expect(smallBuyMinimum(0.44, 0.39, 300)).toBe(1.67);
    expect(smallBuyMinimum(500, 480, 300)).toBeNull(); // a large buy: the price is off, not the size
    expect(smallBuyMinimum(10, 7, 300)).toBeNull(); // $3 short: not a fixed cost
  });

  it("keeps the premium found with a premium hold, for each strategy's own limit", async () => {
    const priced = { stockReference: async () => ({ priceUsd: 96.9, unitsPerToken: 1, quote: null, others: [] }), referenceFailure: () => null };
    const verdict = await run(strategy("ANY_TIME_DEX"), priced as never);
    expect(verdict).toMatchObject({ ok: false, code: "premium", hold: { code: "premium", detail: { premiumPct: 3.2 } } });
  });

  it("ANY_TIME_DEX without a share price checks the DEX price against the last close when the owner set a limit", async () => {
    const calls: { allowLastClose?: boolean }[] = [];
    const closed = (close: number | null) => ({
      stockReference: async (_c: string, _a: string, opts: { allowLastClose?: boolean }) => {
        calls.push(opts);
        return opts.allowLastClose && close !== null ? { priceUsd: close, unitsPerToken: 1, quote: null, others: [] } : null;
      },
      referenceFailure: () => ({ code: "session_closed" as const, reason: "closed", check: "market_session" as const }),
    });
    expect(await run(strategy("ANY_TIME_DEX", { maxLastClosePremiumPct: 5 }), closed(90) as never)).toMatchObject({
      ok: false,
      code: "premium",
      hold: { code: "last_close_premium", detail: { premiumPct: 11.11 } },
    });
    expect(await run(strategy("ANY_TIME_DEX", { maxLastClosePremiumPct: 5 }), closed(98) as never)).toMatchObject({ ok: true });
    // No last close known: the guard can't vouch either way, the buy goes as ANY_TIME_DEX always does.
    expect(await run(strategy("ANY_TIME_DEX", { maxLastClosePremiumPct: 5 }), closed(null) as never)).toMatchObject({ ok: true });
    // Without the limit nothing asks for a last close; with no premium limit either, it is still checked.
    calls.length = 0;
    expect(await run(strategy("ANY_TIME_DEX"), closed(90) as never)).toMatchObject({ ok: true });
    expect(calls.every((c) => !c.allowLastClose)).toBe(true);
    expect(await run(strategy("ANY_TIME_DEX", { maxPremiumPct: null, maxLastClosePremiumPct: 5 }), closed(90) as never)).toMatchObject({ ok: false });
  });
});

describe("the pricing policy through the API", () => {
  let dir: string;
  let app: App;
  let server: FastifyInstance;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "diversify-policy-"));
    app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
    server = await buildServer(app);
  });
  afterEach(async () => {
    vi.useRealTimers();
    await server.close();
    app.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  let made = 0;
  const stock = MOCK_TOKENS[1]!.address;
  async function create(extra: Record<string, unknown> = {}): Promise<Strategy> {
    const address = `0x${(++made).toString(16).padStart(40, "2")}`;
    const w = await server.inject({ method: "POST", url: "/api/wallets", payload: { mode: "watch", chain: "mock", label: `W${made}`, address } });
    const b = await server.inject({
      method: "POST",
      url: "/api/baskets",
      payload: { name: `B${made}`, chain: "mock", items: [{ token: stock, weightBps: 10_000 }] },
    });
    const res = await server.inject({
      method: "POST",
      url: "/api/strategies",
      payload: { name: `S${made}`, walletId: w.json().id, percentBps: 5000, allocation: { mode: "basket", basketId: b.json().id }, ...extra },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as Strategy;
  }
  const markStock = () =>
    app.store.setTokenStock("mock", stock, {
      provider: "xstocks",
      ticker: "AAPL",
      isin: null,
      halted: false,
      multiplier: 1,
      referencePriceUsd: null,
      referenceAt: null,
    });

  it("a new strategy starts on the owner's default policy, which Settings keep", async () => {
    expect((await create()).pricingPolicy).toBe("ANY_TIME_DEX");
    const patch = await server.inject({ method: "PATCH", url: "/api/settings", payload: { defaultPricingPolicy: "EXTENDED_HOURS" } });
    expect(patch.statusCode, patch.body).toBe(200);
    expect(patch.json()).toMatchObject({ defaultPricingPolicy: "EXTENDED_HOURS" });
    expect((await create()).pricingPolicy).toBe("EXTENDED_HOURS");
    // Another settings change leaves it as it is (a patch fills in no default).
    await server.inject({ method: "PATCH", url: "/api/settings", payload: { globalMaxTradeUsd: 100 } });
    expect((await server.inject({ method: "GET", url: "/api/settings" })).json()).toMatchObject({ defaultPricingPolicy: "EXTENDED_HOURS" });
    // Naming one still wins.
    expect((await create({ pricingPolicy: "STRICT_MARKET_HOURS" })).pricingPolicy).toBe("STRICT_MARKET_HOURS");
  });

  it("a default policy that needs a premium limit is checked like a named one: no limit, no strategy", async () => {
    await server.inject({ method: "PATCH", url: "/api/settings", payload: { defaultPricingPolicy: "TWENTY_FOUR_SEVEN_VERIFIED" } });
    const address = `0x${(++made).toString(16).padStart(40, "2")}`;
    const w = await server.inject({ method: "POST", url: "/api/wallets", payload: { mode: "watch", chain: "mock", label: `W${made}`, address } });
    const b = await server.inject({
      method: "POST",
      url: "/api/baskets",
      payload: { name: `B${made}`, chain: "mock", items: [{ token: stock, weightBps: 10_000 }] },
    });
    const res = await server.inject({
      method: "POST",
      url: "/api/strategies",
      payload: {
        name: "No limit",
        walletId: w.json().id,
        percentBps: 5000,
        allocation: { mode: "basket", basketId: b.json().id },
        stockRules: { maxPremiumPct: null },
      },
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json()).toMatchObject({ error: "bad_stock_rules" });
  });

  it("previews which strategies a policy changes, then applies it to them only", async () => {
    const strict = await create({ pricingPolicy: "STRICT_MARKET_HOURS" });
    const already = await create({ pricingPolicy: "ANY_TIME_DEX" });
    markStock(); // the basket put the token in the catalog
    const preview = await server.inject({ method: "POST", url: "/api/strategies/pricing-policy", payload: { policy: "ANY_TIME_DEX" } });
    expect(preview.statusCode, preview.body).toBe(200);
    const p = preview.json() as PricingPolicyApplyResult;
    expect(p.applied).toBe(false);
    expect(p.strategies.find((s) => s.id === strict.id)).toMatchObject({ from: "STRICT_MARKET_HOURS", changes: true, hasStocks: true });
    expect(p.strategies.find((s) => s.id === already.id)).toMatchObject({ changes: false });
    expect(app.store.getStrategy(strict.id)!.pricingPolicy).toBe("STRICT_MARKET_HOURS");

    const applied = await server.inject({
      method: "POST",
      url: "/api/strategies/pricing-policy",
      payload: { policy: "ANY_TIME_DEX", strategyIds: [strict.id], dryRun: false },
    });
    expect(applied.statusCode, applied.body).toBe(200);
    expect(applied.json()).toMatchObject({ applied: true });
    expect(app.store.getStrategy(strict.id)!.pricingPolicy).toBe("ANY_TIME_DEX");
  });

  it("a policy that needs a premium limit is not applied to a strategy without one", async () => {
    const s = await create({ pricingPolicy: "STRICT_MARKET_HOURS", stockRules: { tradingHours: "market_hours", maxPremiumPct: null, closedMarket: "wait" } });
    const res = await server.inject({
      method: "POST",
      url: "/api/strategies/pricing-policy",
      payload: { policy: "TWENTY_FOUR_SEVEN_VERIFIED", strategyIds: [s.id], dryRun: false },
    });
    expect(res.json().strategies[0]).toMatchObject({ needsPremiumLimit: true });
    expect(app.store.getStrategy(s.id)!.pricingPolicy).toBe("STRICT_MARKET_HOURS");
  });

  it("a change of policy looks at once again at the tokens set aside under the old one", async () => {
    const s = await create({ pricingPolicy: "STRICT_MARKET_HOURS" });
    markStock();
    app.executor.health.recordFailure("mock", stock, { code: "session_closed", class: "market", reason: "closed", untilMs: Date.now() + 86_400_000 });
    const body = { ...(s as unknown as Record<string, unknown>), pricingPolicy: "ANY_TIME_DEX" };
    const res = await server.inject({ method: "PUT", url: `/api/strategies/${s.id}`, payload: body });
    expect(res.statusCode, res.body).toBe(200);
    expect(app.executor.health.blocked("mock", stock)).toBeNull();
  });

  it("a strategy says which of its stocks wait and why; the market status says what the sources price", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at("2026-12-19T15:00:00Z")); // Saturday
    const strict = await create({ pricingPolicy: "STRICT_MARKET_HOURS" });
    const dex = await create({ pricingPolicy: "ANY_TIME_DEX", stockRules: { tradingHours: "any", maxPremiumPct: 2, closedMarket: "wait" } });
    markStock();
    const get = async (id: string) => (await server.inject({ method: "GET", url: `/api/strategies/${id}` })).json() as Strategy;
    expect((await get(strict.id)).state.stockWaits).toEqual([
      { token: stock, symbol: expect.any(String), code: "session", reason: null, nextCheckAt: "2026-12-21T14:30:00.000Z" },
    ]);
    expect((await get(dex.id)).state.stockWaits).toEqual([]);
    app.executor.health.recordFailure("mock", stock, { code: "premium", class: "market", reason: "3.2% > 2%", detail: { premiumPct: 3.2 } });
    expect((await get(dex.id)).state.stockWaits).toMatchObject([{ code: "premium", premiumPct: 3.2, limitPct: 2 }]);

    const market = (await server.inject({ method: "GET", url: "/api/market" })).json() as MarketStatus;
    expect(market).toMatchObject({ phase: "closed", nextChangeAt: "2026-12-21T01:00:00.000Z" });
    expect(market.sources.find((s) => s.id === "xstocks")).toMatchObject({ configured: true, extendedHours: true, overnight: true });
  });
});
