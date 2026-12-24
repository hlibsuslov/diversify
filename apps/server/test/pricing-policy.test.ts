import { beforeEach, describe, expect, it, vi } from "vitest";
import { legacyHoursOf, needsPremiumLimit, pricingPolicyOf, stockRulesWithPolicy, type PricingPolicy, type Token } from "@diversify/shared";
import type { SwapQuote } from "../src/chains/types.ts";
import { openDb } from "../src/db/db.ts";
import { Store, type StrategyRow } from "../src/db/store.ts";
import { checkQuote } from "../src/engine/buy-checks.ts";
import { nextUsExtendedOpen, nextUsMarketOpen, usSessionAt } from "../src/engine/market-hours.ts";
import { NO_EXTENDED_SOURCE } from "../src/tokens/pricing-check.ts";
import { stockWindow } from "../src/engine/pricing-policy.ts";
import type { PriceService } from "../src/engine/prices.ts";
import type { TokenCatalog } from "../src/tokens/catalog.ts";
import { ReferencePriceService, type ReferenceProvider } from "../src/tokens/reference-prices.ts";

/**
 * A strategy's pricing policy, decided from the clock (which US session a moment is in, with holidays and daylight saving) and from
 * the prices (what counts as a current reference outside the regular session). Every moment below is a fixed instant: nothing here
 * depends on today's date.
 */

const at = (iso: string) => new Date(iso);

describe("US sessions", () => {
  it("splits a winter weekday (EST, UTC-5) into pre-market, the regular session, after-hours and closed", () => {
    expect(usSessionAt(at("2026-12-09T08:59:00Z"))).toBe("closed"); // 03:59
    expect(usSessionAt(at("2026-12-09T09:00:00Z"))).toBe("pre"); // 04:00
    expect(usSessionAt(at("2026-12-09T14:29:00Z"))).toBe("pre"); // 09:29
    expect(usSessionAt(at("2026-12-09T14:30:00Z"))).toBe("regular"); // 09:30
    expect(usSessionAt(at("2026-12-09T20:59:00Z"))).toBe("regular"); // 15:59
    expect(usSessionAt(at("2026-12-09T21:00:00Z"))).toBe("post"); // 16:00
    expect(usSessionAt(at("2026-12-10T00:59:00Z"))).toBe("post"); // 19:59
    expect(usSessionAt(at("2026-12-10T01:00:00Z"))).toBe("closed"); // 20:00
  });

  it("moves with daylight saving: the same New York hours are an hour earlier in UTC in summer, and the change itself is followed", () => {
    expect(usSessionAt(at("2026-07-14T07:59:00Z"))).toBe("closed"); // 03:59 EDT
    expect(usSessionAt(at("2026-07-14T08:00:00Z"))).toBe("pre"); // 04:00 EDT
    expect(usSessionAt(at("2026-07-14T13:30:00Z"))).toBe("regular");
    expect(usSessionAt(at("2026-07-14T20:00:00Z"))).toBe("post");
    expect(usSessionAt(at("2026-07-15T00:00:00Z"))).toBe("closed");
    // Daylight saving began on Sunday 8 March 2026: Friday 6 March is still EST, Monday 9 March EDT.
    expect(usSessionAt(at("2026-03-06T09:00:00Z"))).toBe("pre");
    expect(usSessionAt(at("2026-03-09T08:00:00Z"))).toBe("pre");
    expect(usSessionAt(at("2026-03-09T09:00:00Z"))).toBe("pre");
    expect(usSessionAt(at("2026-03-09T07:59:00Z"))).toBe("closed");
    // and ended on Sunday 1 November: Monday 2 November is EST again.
    expect(usSessionAt(at("2026-11-02T08:59:00Z"))).toBe("closed");
    expect(usSessionAt(at("2026-11-02T09:00:00Z"))).toBe("pre");
  });

  it("has no session on weekends or full holidays, and shortens the day before Thanksgiving's Friday and Christmas Eve", () => {
    expect(usSessionAt(at("2026-12-12T15:00:00Z"))).toBe("closed"); // Saturday
    expect(usSessionAt(at("2026-12-13T15:00:00Z"))).toBe("closed"); // Sunday
    expect(usSessionAt(at("2026-12-25T15:00:00Z"))).toBe("closed"); // Christmas, a Friday
    expect(usSessionAt(at("2026-12-25T11:00:00Z"))).toBe("closed"); // no pre-market either
    expect(usSessionAt(at("2026-11-26T22:00:00Z"))).toBe("closed"); // Thanksgiving: no after-hours either
    expect(usSessionAt(at("2026-01-19T15:00:00Z"))).toBe("closed"); // Martin Luther King Jr. Day
    expect(usSessionAt(at("2026-01-20T15:00:00Z"))).toBe("regular"); // the day after
    // Christmas Eve 2026 closes at 13:00 New York; after-hours then runs until 17:00.
    expect(usSessionAt(at("2026-12-24T17:59:00Z"))).toBe("regular");
    expect(usSessionAt(at("2026-12-24T18:00:00Z"))).toBe("post");
    expect(usSessionAt(at("2026-12-24T21:59:00Z"))).toBe("post");
    expect(usSessionAt(at("2026-12-24T22:00:00Z"))).toBe("closed");
  });

  it("finds the exact minute the next session starts, not the next quarter hour", () => {
    expect(nextUsMarketOpen(at("2026-12-14T14:20:07Z")).toISOString()).toBe("2026-12-14T14:30:00.000Z");
    expect(nextUsMarketOpen(at("2026-12-11T22:00:00Z")).toISOString()).toBe("2026-12-14T14:30:00.000Z"); // Friday evening -> Monday
    expect(nextUsMarketOpen(at("2026-12-14T14:30:00Z")).toISOString()).toBe("2026-12-14T14:30:00.000Z"); // already open
    expect(nextUsExtendedOpen(at("2026-12-12T01:30:00Z")).toISOString()).toBe("2026-12-14T09:00:00.000Z"); // Friday 20:30 -> Monday 04:00
    expect(nextUsExtendedOpen(at("2026-12-11T22:00:00Z")).toISOString()).toBe("2026-12-11T22:00:00.000Z"); // after-hours is running
    expect(nextUsExtendedOpen(at("2026-12-24T23:00:00Z")).toISOString()).toBe("2026-12-28T09:00:00.000Z"); // over Christmas to Monday
  });
});

describe("the time gate of each pricing policy", () => {
  const WED_PRE = at("2026-12-16T11:00:00Z"); // 06:00 New York
  const WED_REGULAR = at("2026-12-16T15:00:00Z");
  const WED_POST = at("2026-12-16T22:00:00Z"); // 17:00
  const WED_NIGHT = at("2026-12-17T03:00:00Z"); // 22:00
  const SATURDAY = at("2026-12-19T15:00:00Z");
  const CHRISTMAS = at("2026-12-25T15:00:00Z");
  const iso = (d: Date | null) => d?.toISOString() ?? null;

  it("STRICT_MARKET_HOURS opens for the regular session only and says when it opens next", () => {
    const w = (d: Date) => stockWindow("STRICT_MARKET_HOURS", d, { extendedSource: true });
    expect(w(WED_REGULAR)).toMatchObject({ open: true, session: "regular", effective: "STRICT_MARKET_HOURS", nextCheckAt: null, note: null });
    expect(w(WED_PRE)).toMatchObject({ open: false, session: "pre" });
    expect(iso(w(WED_PRE).nextCheckAt)).toBe("2026-12-16T14:30:00.000Z");
    expect(w(WED_POST).open).toBe(false);
    expect(iso(w(WED_POST).nextCheckAt)).toBe("2026-12-17T14:30:00.000Z");
    expect(iso(w(SATURDAY).nextCheckAt)).toBe("2026-12-21T14:30:00.000Z");
    expect(iso(w(CHRISTMAS).nextCheckAt)).toBe("2026-12-28T14:30:00.000Z");
  });

  it("EXTENDED_HOURS with an extended-hours source opens for pre-market, the regular session and after-hours, not for the night, weekends or holidays", () => {
    const w = (d: Date) => stockWindow("EXTENDED_HOURS", d, { extendedSource: true });
    for (const [moment, session] of [
      [WED_PRE, "pre"],
      [WED_REGULAR, "regular"],
      [WED_POST, "post"],
    ] as const) {
      expect(w(moment)).toMatchObject({ open: true, session, effective: "EXTENDED_HOURS", note: null });
    }
    expect(w(WED_NIGHT)).toMatchObject({ open: false, session: "closed", effective: "EXTENDED_HOURS" });
    expect(iso(w(WED_NIGHT).nextCheckAt)).toBe("2026-12-17T09:00:00.000Z");
    expect(iso(w(SATURDAY).nextCheckAt)).toBe("2026-12-21T09:00:00.000Z");
    expect(iso(w(CHRISTMAS).nextCheckAt)).toBe("2026-12-28T09:00:00.000Z");
  });

  it("EXTENDED_HOURS with no extended-hours source behaves exactly like STRICT_MARKET_HOURS, and says so", () => {
    for (const d of [WED_PRE, WED_REGULAR, WED_POST, WED_NIGHT, SATURDAY, CHRISTMAS]) {
      const extended = stockWindow("EXTENDED_HOURS", d, { extendedSource: false });
      const strict = stockWindow("STRICT_MARKET_HOURS", d, { extendedSource: false });
      expect({ open: extended.open, at: iso(extended.nextCheckAt), effective: extended.effective }).toEqual({
        open: strict.open,
        at: iso(strict.nextCheckAt),
        effective: "STRICT_MARKET_HOURS",
      });
      expect(extended.note).toBe(NO_EXTENDED_SOURCE);
    }
    expect(NO_EXTENDED_SOURCE).toMatch(/like STRICT_MARKET_HOURS/);
  });

  it("ADAPTIVE and TWENTY_FOUR_SEVEN_VERIFIED have no time gate: their price checks decide, at any hour", () => {
    for (const policy of ["ADAPTIVE", "TWENTY_FOUR_SEVEN_VERIFIED"] as const) {
      for (const d of [WED_PRE, WED_REGULAR, WED_POST, WED_NIGHT, SATURDAY, CHRISTMAS]) {
        expect(stockWindow(policy, d, { extendedSource: false })).toMatchObject({ open: true, effective: policy, nextCheckAt: null, note: null });
      }
    }
  });
});

describe("older stock rules and the policy they stand for", () => {
  it("maps tradingHours to a policy: in the session only is STRICT_MARKET_HOURS, any time is TWENTY_FOUR_SEVEN_VERIFIED (waiting or last close alike)", () => {
    expect(pricingPolicyOf({ tradingHours: "market_hours" })).toBe("STRICT_MARKET_HOURS");
    expect(pricingPolicyOf({ tradingHours: "market_hours", closedMarket: "last_close" })).toBe("STRICT_MARKET_HOURS");
    expect(pricingPolicyOf({ tradingHours: "any", closedMarket: "wait" })).toBe("TWENTY_FOUR_SEVEN_VERIFIED");
    expect(pricingPolicyOf({ tradingHours: "any", closedMarket: "last_close" })).toBe("TWENTY_FOUR_SEVEN_VERIFIED");
  });

  it("keeps the older rules as given when the policy is the one they stand for, so a saved last-close fallback survives a save", () => {
    const rules = { tradingHours: "any" as const, closedMarket: "last_close" as const, maxPremiumPct: 1 };
    expect(stockRulesWithPolicy(rules, undefined)).toEqual({ rules, policy: "TWENTY_FOUR_SEVEN_VERIFIED" });
    expect(stockRulesWithPolicy(rules, "TWENTY_FOUR_SEVEN_VERIFIED")).toEqual({ rules, policy: "TWENTY_FOUR_SEVEN_VERIFIED" });
  });

  it("stores a different policy next to the older rules it implies, dropping the last-close fallback no policy offers", () => {
    const rules = { tradingHours: "any" as const, closedMarket: "last_close" as const, maxPremiumPct: 1 };
    expect(stockRulesWithPolicy(rules, "STRICT_MARKET_HOURS")).toEqual({
      rules: { tradingHours: "market_hours", closedMarket: "wait", maxPremiumPct: 1 },
      policy: "STRICT_MARKET_HOURS",
    });
    expect(stockRulesWithPolicy(rules, "ADAPTIVE")).toMatchObject({ rules: { tradingHours: "any", closedMarket: "wait" }, policy: "ADAPTIVE" });
    expect(stockRulesWithPolicy({ tradingHours: "any", closedMarket: "wait", maxPremiumPct: 2 }, "EXTENDED_HOURS")).toMatchObject({
      rules: { tradingHours: "market_hours", closedMarket: "wait" },
      policy: "EXTENDED_HOURS",
    });
    const all: PricingPolicy[] = ["STRICT_MARKET_HOURS", "EXTENDED_HOURS", "ADAPTIVE", "TWENTY_FOUR_SEVEN_VERIFIED"];
    expect(all.map(legacyHoursOf)).toEqual(["market_hours", "market_hours", "any", "any"]);
    expect(all.filter(needsPremiumLimit)).toEqual(["EXTENDED_HOURS", "ADAPTIVE", "TWENTY_FOUR_SEVEN_VERIFIED"]);
  });

  it("reads a strategy saved before policies by its rules, and a saved policy back unchanged", () => {
    const store = new Store(openDb(":memory:"));
    store.insertWallet({ id: "w", chain: "mock", address: "0xabc", label: "w", role: "deposit", secret: null });
    const save = (extra: Record<string, unknown>) => {
      return store.saveStrategy(null, "mock", {
        name: "S",
        enabled: false,
        walletId: "w",
        triggerAssets: ["*"],
        percentBps: 5000,
        allocation: { mode: "basket", basketId: "b" },
        maxAssetsPerBuy: 1,
        schedule: { mode: "per_deposit" },
        minBatchUsd: null,
        maxFeePct: 2,
        feeLevel: "economy",
        minDepositUsd: null,
        minTradeUsd: null,
        maxTradeUsd: null,
        dailyCapUsd: null,
        slippageBps: 100,
        maxPriceImpactBps: 300,
        minLiquidityUsd: null,
        unavailableFunds: "keep",
        onClose: "ask",
        stockRules: { tradingHours: "market_hours", maxPremiumPct: 2, closedMarket: "wait" },
        dex: "auto",
        destination: { mode: "hold" },
        ...extra,
      } as never);
    };
    const legacy = save({ stockRules: { tradingHours: "any", maxPremiumPct: 1, closedMarket: "last_close" } });
    expect(legacy).toMatchObject({ pricingPolicy: "TWENTY_FOUR_SEVEN_VERIFIED", stockRules: { tradingHours: "any", closedMarket: "last_close" } });
    // A row written before policies existed has no pricingPolicy in its config at all.
    store.db.prepare("UPDATE strategies SET config = json_remove(config, '$.pricingPolicy') WHERE id = ?").run(legacy.id);
    expect(store.getStrategy(legacy.id)).toMatchObject({ pricingPolicy: "TWENTY_FOUR_SEVEN_VERIFIED", stockRules: { closedMarket: "last_close" } });
    store.db.prepare("UPDATE strategies SET config = json_set(config, '$.stockRules.tradingHours', 'market_hours') WHERE id = ?").run(legacy.id);
    expect(store.getStrategy(legacy.id)!.pricingPolicy).toBe("STRICT_MARKET_HOURS");
    // A row written before the last-close limit has no maxLastClosePremiumPct: it reads as null (off), as the API schema requires.
    store.db.prepare("UPDATE strategies SET config = json_remove(config, '$.stockRules.maxLastClosePremiumPct') WHERE id = ?").run(legacy.id);
    expect(store.getStrategy(legacy.id)!.stockRules.maxLastClosePremiumPct).toBeNull();
    expect(store.listStrategies().find((x) => x.id === legacy.id)!.stockRules.maxLastClosePremiumPct).toBeNull();
    // A policy is stored with the rules it implies, and read back as saved.
    for (const policy of ["EXTENDED_HOURS", "ADAPTIVE"] as const) {
      const s = store.saveStrategy(legacy.id, "mock", {
        ...legacy,
        pricingPolicy: policy,
        stockRules: { ...legacy.stockRules, tradingHours: "market_hours" },
      } as never);
      expect(s).toMatchObject({ pricingPolicy: policy, stockRules: { tradingHours: legacyHoursOf(policy), closedMarket: "wait" } });
      expect(store.getStrategy(legacy.id)!.pricingPolicy).toBe(policy);
    }
  });
});

// ---------- the price side ----------

const WED_PRE = Date.parse("2026-12-16T11:00:00Z");
const WED_REGULAR = Date.parse("2026-12-16T15:00:00Z");
const WED_POST = Date.parse("2026-12-16T22:00:00Z");
const SATURDAY = Date.parse("2026-12-19T15:00:00Z");
const MIN = 60_000;

const token = {
  chain: "ethereum",
  address: "0x1111111111111111111111111111111111111111",
  symbol: "NVDAx",
  name: "NVIDIA xStock",
  decimals: 18,
  assetClass: "stock",
  stock: { provider: "xstocks", ticker: "NVDA", isin: null, halted: false, multiplier: null, referencePriceUsd: null, referenceAt: null },
} as unknown as Token;

/** A source that always answers with one quote, stamped by the source `ageMs` before the clock (null: it gives no quote time). */
function source(id: string, price: number, opts: { extended?: boolean; ageMs?: number | null; now: () => number }): ReferenceProvider {
  return {
    id,
    label: id,
    configured: true,
    ...(opts.extended ? { extendedHours: true } : {}),
    supports: () => true,
    async fetch() {
      return { priceUsd: price, quoteTime: opts.ageMs === null ? null : opts.now() - (opts.ageMs ?? 30_000), confidencePct: 0.1 };
    },
  };
}

describe("what counts as a current reference under each policy", () => {
  let now = WED_REGULAR;
  let store: Store;
  beforeEach(() => {
    store = new Store(openDb(":memory:"));
    now = WED_REGULAR;
  });
  const service = (...providers: ReferenceProvider[]) => new ReferencePriceService(store, providers, { now: () => now, random: () => 0.5 });
  const clock = () => now;

  it("EXTENDED_HOURS in pre-market and after-hours takes only a source that covers those hours", async () => {
    const extended = source("overnight-feed", 600, { extended: true, now: clock });
    const regularOnly = source("regular-feed", 600, { now: clock });
    for (const moment of [WED_PRE, WED_POST]) {
      now = moment;
      expect(await service(extended).check(token, { policy: "EXTENDED_HOURS" })).toMatchObject({
        ok: true,
        quote: { source: "overnight-feed", priceUsd: 600 },
      });
      // A regular-hours quote that happens to be fresh is not a price for these hours.
      expect(await service(regularOnly).check(token, { policy: "EXTENDED_HOURS" })).toMatchObject({
        ok: false,
        code: "no_reference_price",
        check: "reference_price",
      });
      // Mixed: the regular source is left out, the extended one decides.
      expect(await service(regularOnly, extended).check(token, { policy: "EXTENDED_HOURS" })).toMatchObject({ ok: true, quote: { source: "overnight-feed" } });
    }
  });

  it("EXTENDED_HOURS in the regular session takes any current source, like the others", async () => {
    expect(await service(source("regular-feed", 600, { now: clock })).check(token, { policy: "EXTENDED_HOURS" })).toMatchObject({ ok: true });
  });

  it("EXTENDED_HOURS at night waits for the next extended session; with no extended source it says it waits for the regular one", async () => {
    now = SATURDAY;
    const withSource = service(source("overnight-feed", 600, { extended: true, ageMs: 10 * MIN, now: clock }));
    expect(await withSource.check(token, { policy: "EXTENDED_HOURS" })).toMatchObject({
      ok: false,
      code: "session_closed",
      check: "market_session",
      untilMs: Date.parse("2026-12-21T09:00:00Z"),
    });
    const without = await service(source("regular-feed", 600, { ageMs: 10 * MIN, now: clock })).check(token, { policy: "EXTENDED_HOURS" });
    expect(without).toMatchObject({ ok: false, code: "session_closed", check: "market_session", untilMs: Date.parse("2026-12-21T14:30:00Z") });
    expect(!without.ok && without.reason).toContain(NO_EXTENDED_SOURCE);
    // STRICT says the same minus the note.
    const strict = await service(source("regular-feed", 600, { ageMs: 10 * MIN, now: clock })).check(token, { policy: "STRICT_MARKET_HOURS" });
    expect(strict).toMatchObject({ ok: false, code: "session_closed", untilMs: Date.parse("2026-12-21T14:30:00Z") });
    expect(!strict.ok && strict.reason).not.toContain(NO_EXTENDED_SOURCE);
  });

  it("ADAPTIVE outside the regular session needs two independent current quotes, agreeing within the premium limit", async () => {
    now = WED_PRE;
    const a = (price: number) => source("pyth", price, { now: clock });
    const b = (price: number) => source("second", price, { now: clock });
    // One source alone is never enough.
    expect(await service(a(600)).check(token, { policy: "ADAPTIVE", maxSpreadPct: 2 })).toMatchObject({
      ok: false,
      code: "no_reference_price",
      check: "reference_agreement",
    });
    // Two that agree within the limit.
    expect(await service(a(600), b(603)).check(token, { policy: "ADAPTIVE", maxSpreadPct: 2 })).toMatchObject({ ok: true });
    // 0.5% apart is fine for a 2% limit and not for a 0.3% one.
    expect(await service(a(600), b(603)).check(token, { policy: "ADAPTIVE", maxSpreadPct: 0.3 })).toMatchObject({
      ok: false,
      code: "diverged",
      check: "reference_agreement",
    });
    // A premium limit looser than the engine's own 2% never loosens the agreement.
    expect(await service(a(600), b(615)).check(token, { policy: "ADAPTIVE", maxSpreadPct: 10 })).toMatchObject({ ok: false, code: "diverged" });
  });

  it("ADAPTIVE in the regular session is as strict as the others and no stricter: one current source is enough", async () => {
    now = WED_REGULAR;
    expect(await service(source("issuer", 600, { ageMs: null, now: clock })).check(token, { policy: "ADAPTIVE", maxSpreadPct: 2 })).toMatchObject({ ok: true });
  });

  it("ADAPTIVE outside the session with only the issuer's API (no quote time) has no current quote at all: it waits for the session", async () => {
    now = SATURDAY;
    expect(await service(source("issuer", 600, { ageMs: null, now: clock })).check(token, { policy: "ADAPTIVE", maxSpreadPct: 2 })).toMatchObject({
      ok: false,
      code: "session_closed",
      check: "market_session",
    });
  });

  it("TWENTY_FOUR_SEVEN_VERIFIED buys on a weekend only with a current timestamped quote, never without", async () => {
    now = SATURDAY;
    // A quote ten minutes old, or one with no time at all, is not a price now. (Each check has its own store: a good quote is kept.)
    const fresh = () => {
      store = new Store(openDb(":memory:"));
      return service;
    };
    expect(await fresh()(source("feed", 600, { ageMs: 10 * MIN, now: clock })).check(token, { policy: "TWENTY_FOUR_SEVEN_VERIFIED" })).toMatchObject({
      ok: false,
      code: "session_closed",
    });
    expect(await fresh()(source("issuer", 600, { ageMs: null, now: clock })).check(token, { policy: "TWENTY_FOUR_SEVEN_VERIFIED" })).toMatchObject({
      ok: false,
    });
    expect(await fresh()(source("feed", 600, { now: clock })).check(token, { policy: "TWENTY_FOUR_SEVEN_VERIFIED" })).toMatchObject({ ok: true });
  });

  it("reports whether any configured source covers extended hours", () => {
    expect(service(source("a", 1, { now: clock })).hasExtendedSource()).toBe(false);
    expect(service(source("a", 1, { now: clock }), source("b", 1, { extended: true, now: clock })).hasExtendedSource()).toBe(true);
    expect(service(source("b", 1, { extended: true, now: clock })).coversExtendedHours("b")).toBe(true);
    expect(service(source("b", 1, { extended: true, now: clock })).coversExtendedHours("a")).toBe(false);
  });
});

// ---------- the verdict ----------

describe("the buy check says which check refused a stock buy, and when to look again", () => {
  const quote = { dex: "uniswap-v3", expectedOut: 10n ** 18n, priceImpactBps: 0, liquidityUsd: null } as unknown as SwapQuote;
  const strategy = (pricingPolicy: PricingPolicy, rules: Partial<StrategyRow["stockRules"]> = {}): StrategyRow =>
    ({
      pricingPolicy,
      stockRules: { tradingHours: legacyHoursOf(pricingPolicy), maxPremiumPct: 2, closedMarket: "wait", ...rules },
    }) as StrategyRow;
  const run = (s: StrategyRow | null, catalog: Partial<TokenCatalog>, over: { token?: Token; usdIn?: number | null } = {}) =>
    checkQuote(
      { prices: { limitValueUsd: async () => null, inConflict: () => false } as unknown as PriceService, catalog: catalog as TokenCatalog },
      {
        chain: "ethereum",
        quote,
        usdIn: over.usdIn === undefined ? 100 : over.usdIn,
        token: over.token ?? token,
        strategy: s,
        maxImpactBps: 300,
        minLiquidityUsd: null,
      },
    );

  it("a closed market: check market_session, and the next session as the time to look again", async () => {
    const untilMs = Date.parse("2026-12-21T14:30:00Z");
    const stockReference = vi.fn().mockResolvedValue(null);
    const referenceFailure = () => ({ code: "session_closed" as const, reason: "the US market is closed", untilMs, check: "market_session" as const });
    const v = await run(strategy("STRICT_MARKET_HOURS"), { stockReference, referenceFailure });
    expect(v).toMatchObject({ ok: false, code: "session_closed", check: "market_session", nextCheckAt: untilMs, hold: { scope: "asset", untilMs } });
    expect(stockReference).toHaveBeenCalledWith("ethereum", token.address, { allowLastClose: false, policy: "STRICT_MARKET_HOURS", maxSpreadPct: 2 });
  });

  it("no current price: check reference_price with no time to look again (the token's own wait applies)", async () => {
    const v = await run(strategy("TWENTY_FOUR_SEVEN_VERIFIED"), {
      stockReference: async () => null,
      referenceFailure: () => ({ code: "no_reference_price", reason: "none", check: "reference_price" }),
    });
    expect(v).toMatchObject({ ok: false, code: "no_reference_price", check: "reference_price" });
    expect(v).not.toHaveProperty("nextCheckAt");
  });

  it("sources that disagree: check reference_agreement; a corporate action: its own check and its end", async () => {
    const diverged = await run(strategy("ADAPTIVE"), {
      stockReference: async () => null,
      referenceFailure: () => ({ code: "diverged", reason: "pyth $600.00, other $620.00", check: "reference_agreement" }),
    });
    expect(diverged).toMatchObject({ ok: false, code: "reference_diverged", check: "reference_agreement" });
    const action = await run(strategy("STRICT_MARKET_HOURS"), {
      stockReference: async () => null,
      referenceFailure: () => ({ code: "corporate_action", reason: "split", untilMs: 5_000, check: "corporate_action" }),
    });
    expect(action).toMatchObject({ ok: false, code: "corporate_action", check: "corporate_action", nextCheckAt: 5_000 });
  });

  it("a premium over the limit: check premium; a halted issuer: check issuer_halt", async () => {
    const priced = { stockReference: async () => ({ priceUsd: 90, unitsPerToken: 1, quote: null, others: [] }), referenceFailure: () => null };
    expect(await run(strategy("ADAPTIVE"), priced as never)).toMatchObject({ ok: false, code: "premium", check: "premium" });
    const halted = { ...token, stock: { ...token.stock!, halted: true } } as Token;
    expect(await run(strategy("ADAPTIVE"), priced as never, { token: halted })).toMatchObject({ ok: false, code: "halted", check: "issuer_halt" });
  });

  it("passes on a fair price with no refusal fields, and the premium is not checked without a limit", async () => {
    const fair = { stockReference: vi.fn().mockResolvedValue({ priceUsd: 100, unitsPerToken: 1, quote: null, others: [] }), referenceFailure: () => null };
    const ok = await run(strategy("ADAPTIVE"), fair as never);
    expect(ok).toMatchObject({ ok: true, reference: { premiumPct: 0 } });
    expect(ok).not.toHaveProperty("check");
    const free = { stockReference: vi.fn(), referenceFailure: () => null };
    expect(await run(strategy("STRICT_MARKET_HOURS", { maxPremiumPct: null }), free as never)).toMatchObject({ ok: true });
    expect(free.stockReference).not.toHaveBeenCalled();
  });

  it("ANY_TIME_DEX buys at the DEX price when there is no current share price, but never past sources that disagree", async () => {
    const closed = {
      stockReference: async () => null,
      referenceFailure: () => ({ code: "session_closed" as const, reason: "closed", untilMs: 1, check: "market_session" as const }),
    };
    const night = await run(strategy("ANY_TIME_DEX"), closed);
    expect(night).toMatchObject({ ok: true });
    expect(night).not.toHaveProperty("reference");
    const none = {
      stockReference: async () => null,
      referenceFailure: () => ({ code: "no_reference_price" as const, reason: "none", check: "reference_price" as const }),
    };
    expect(await run(strategy("ANY_TIME_DEX"), none)).toMatchObject({ ok: true });
    // The same moment under any other policy waits.
    expect(await run(strategy("TWENTY_FOUR_SEVEN_VERIFIED"), closed)).toMatchObject({ ok: false, code: "session_closed" });
    const diverged = {
      stockReference: async () => null,
      referenceFailure: () => ({ code: "diverged" as const, reason: "a $1, b $2", check: "reference_agreement" as const }),
    };
    expect(await run(strategy("ANY_TIME_DEX"), diverged)).toMatchObject({ ok: false, code: "reference_diverged" });
    const action = {
      stockReference: async () => null,
      referenceFailure: () => ({ code: "corporate_action" as const, reason: "split", check: "corporate_action" as const }),
    };
    expect(await run(strategy("ANY_TIME_DEX"), action)).toMatchObject({ ok: false, code: "corporate_action" });
  });

  it("a buy more than 10% under the share price is a wrong share count, not a bargain: it waits, whatever the ratio and the policy", async () => {
    const at = (priceUsd: number, unitsPerToken: number) =>
      ({ stockReference: async () => ({ priceUsd, unitsPerToken, quote: null, others: [] }), referenceFailure: () => null }) as never;
    const held = { ok: false, code: "corporate_action", check: "corporate_action", hold: { scope: "asset", code: "corporate_action" } };
    for (const policy of ["ADAPTIVE", "ANY_TIME_DEX"] as const) {
      // $100 for a tenth of a $200 share counted as a whole one: five times too much that reads as half price.
      expect(await run(strategy(policy), at(200, 1))).toMatchObject(held);
      // Said to be 8 shares of $99 and really 0.8: counting one share instead would pass 26% over.
      expect(await run(strategy(policy), at(99, 8))).toMatchObject(held);
    }
    expect(await run(strategy("ADAPTIVE"), at(110, 1))).toMatchObject({ ok: true }); // 9.1% under
    expect(await run(strategy("ADAPTIVE"), at(10, 10))).toMatchObject({ ok: true, reference: { unitsPerToken: 10, premiumPct: 0 } });
    const close = {
      stockReference: vi.fn().mockResolvedValueOnce(null).mockResolvedValue({ priceUsd: 200, unitsPerToken: 1, quote: null, others: [] }),
      referenceFailure: () => ({ code: "session_closed", reason: "closed", check: "market_session" }),
    };
    expect(await run(strategy("ANY_TIME_DEX", { maxLastClosePremiumPct: 5 }), close as never)).toMatchObject(held);
  });

  it("ANY_TIME_DEX with a last-close limit waits when a split makes that close unusable, not buys unguarded", async () => {
    const catalog = {
      stockReference: async () => null,
      referenceFailure: vi
        .fn()
        .mockReturnValueOnce({ code: "session_closed", reason: "closed", check: "market_session" })
        .mockReturnValue({ code: "corporate_action", reason: "split", check: "corporate_action" }),
    };
    expect(await run(strategy("ANY_TIME_DEX", { maxLastClosePremiumPct: 5 }), catalog as never)).toMatchObject({ ok: false, code: "corporate_action" });
  });

  it("ANY_TIME_DEX still checks the premium whenever a current share price exists", async () => {
    const priced = { stockReference: async () => ({ priceUsd: 90, unitsPerToken: 1, quote: null, others: [] }), referenceFailure: () => null };
    expect(await run(strategy("ANY_TIME_DEX"), priced as never)).toMatchObject({ ok: false, code: "premium" });
    const fair = { stockReference: async () => ({ priceUsd: 100, unitsPerToken: 1, quote: null, others: [] }), referenceFailure: () => null };
    expect(await run(strategy("ANY_TIME_DEX"), fair as never)).toMatchObject({ ok: true, reference: { premiumPct: 0 } });
  });

  it("ANY_TIME_DEX has no time gate and may be saved without a premium limit", () => {
    for (const at of ["2026-12-19T15:00:00Z", "2026-12-17T03:00:00Z", "2026-12-25T15:00:00Z"]) {
      expect(stockWindow("ANY_TIME_DEX", new Date(at), { extendedSource: false })).toMatchObject({ open: true, nextCheckAt: null });
    }
    expect(needsPremiumLimit("ANY_TIME_DEX")).toBe(false);
  });

  it("the last-close fallback is read from the older rule and only with TWENTY_FOUR_SEVEN_VERIFIED", async () => {
    const stockReference = vi.fn().mockResolvedValue(null);
    const catalog = { stockReference, referenceFailure: () => null };
    await run(strategy("TWENTY_FOUR_SEVEN_VERIFIED", { closedMarket: "last_close" }), catalog as never);
    await run(strategy("ADAPTIVE", { closedMarket: "last_close" }), catalog as never);
    await run(strategy("STRICT_MARKET_HOURS", { closedMarket: "last_close" }), catalog as never);
    expect(stockReference.mock.calls.map((c) => c[2])).toEqual([
      { allowLastClose: true, policy: "TWENTY_FOUR_SEVEN_VERIFIED", maxSpreadPct: 2 },
      { allowLastClose: false, policy: "ADAPTIVE", maxSpreadPct: 2 },
      { allowLastClose: false, policy: "STRICT_MARKET_HOURS", maxSpreadPct: 2 },
    ]);
  });
});
