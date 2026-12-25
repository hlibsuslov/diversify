/** The one line a basket row says about a buy: every step of the order, its tone, and the sentence a screen reader gets. */
import { beforeEach, describe, expect, it } from "vitest";
import type { LiquidityAdvice, Placement, PlacementOption } from "@diversify/shared";
import { needsLook, rowStatus, type RowStatusInput } from "../src/features/baskets/row-status.ts";
import type { LiquidityView } from "../src/hooks/use-liquidity.ts";
import { setLocale, TRANSLATORS } from "../src/lib/i18n/core.ts";

const t = TRANSLATORS.en;
const TOKEN = `0x${"1".padStart(40, "0")}`;
const OTHER = `0x${"2".padStart(40, "0")}`;

const step = (usd: number, costPct: number | null, status = costPct === null ? "INSUFFICIENT_LIQUIDITY" : "TRADABLE") => ({ usd, costPct, status });

const view = (over: Partial<LiquidityView> = {}): LiquidityView => ({
  chain: "ethereum",
  token: TOKEN,
  // An hour ago: fresh, so no age is shown.
  checkedAt: new Date(Date.now() - 3_600_000).toISOString(),
  stale: false,
  steps: [step(10, 0.06), step(100, 0.35), step(1_000, 0.4), step(10_000, 0.6)],
  comfortableUsd: 1_000,
  limitUsd: 10_000,
  limitPct: 1.5,
  testedUpToUsd: 10_000,
  grade: "deep",
  buyUsd: 24,
  buyCostPct: 0.35,
  marketMaker: false,
  poolsUsd: null,
  volume24hUsd: null,
  queued: false,
  wait: null,
  ...over,
});

const option = (over: Partial<PlacementOption> = {}): PlacementOption => ({
  chain: "ethereum",
  address: TOKEN,
  symbol: "NVDAon",
  issuer: "ondo",
  kind: "stock",
  eligible: true,
  recommended: true,
  costPct: { impact: 0.1, network: 0.1, funding: 0, total: 0.2 },
  liquidityUsd: null,
  checks: [],
  state: "best",
  why: null,
  native: true,
  comfortableUsd: 1_000,
  comfortableAtMax: false,
  checkedAt: null,
  session: null,
  premiumPct: null,
  minBuy: null,
  betterVenue: null,
  unlisted: false,
  queued: false,
  wait: null,
  position: null,
  ...over,
});
const fails = (code: NonNullable<PlacementOption["why"]>["code"], usd: number | null = null, pct: number | null = null) =>
  option({ state: "fails", eligible: false, recommended: false, why: { code, usd, pct, text: "" } });
/** The same issuer's token on Solana, the engine's choice and cheaper. */
const onSolana = (over: Partial<PlacementOption> = {}) =>
  option({ chain: "solana", address: OTHER, costPct: { impact: 0.05, network: 0, funding: 0, total: 0.05 }, ...over });
const fine = (over: Partial<PlacementOption> = {}) => option({ state: "fine", recommended: false, ...over });

const placement = (...options: PlacementOption[]): Placement => ({
  kind: "stock",
  underlying: "NVDA",
  name: "NVIDIA",
  buyUsd: 24,
  rules: {} as Placement["rules"],
  options,
  reason: "",
  notes: [],
  session: null,
});

const advice = (code: LiquidityAdvice["code"], boundUsd: number | null = null): LiquidityAdvice => ({ token: TOKEN, code, buyUsd: 96, boundUsd });

const at = (over: Partial<RowStatusInput> = {}) => rowStatus({ chain: "ethereum", token: TOKEN, profile: view(), lookup: "ready", ...over }, t);
/** What the cell shows: the words, with what follows them quieter. */
const shown = (over: Partial<RowStatusInput> = {}) => {
  const s = at(over);
  return s && (s.detail ? `${s.text} · ${s.detail}` : s.text);
};

beforeEach(() => setLocale("en"));

describe("all well", () => {
  it("says the grade and what this buy costs", () => {
    expect(at()).toEqual({ reason: "ok", tone: "ok", dot: "deep", text: "Deep", detail: "0.35%", label: "Deep, a buy costs 0.35%", needsLook: false });
    expect(shown({ profile: view({ grade: "ok", buyCostPct: 0.52 }) })).toBe("OK · 0.52%");
    expect(shown({ profile: view({ grade: "ok", buyCostPct: 1.24 }) })).toBe("OK · 1.2%");
  });

  it("a thin market that still fills is a grade, not a warning", () => {
    const s = at({ profile: view({ grade: "thin", comfortableUsd: null, buyCostPct: 0.9 }) });
    expect(s).toMatchObject({ reason: "ok", tone: "ok", dot: "thin", text: "Thin", detail: "0.90%", needsLook: false });
  });

  it("keeps the grade alone when the buy's cost isn't known", () => {
    expect(at({ profile: view({ buyCostPct: null }) })).toMatchObject({ text: "Deep", detail: null, label: "Deep" });
  });

  it("a placement that passes changes nothing", () => {
    expect(shown({ placement: placement(option()) })).toBe("Deep · 0.35%");
    expect(shown({ placement: placement(onSolana({ address: TOKEN, chain: "ethereum" })) })).toBe("Deep · 0.35%");
  });
});

describe("1: a failed rule, or nothing fills", () => {
  it("says the rule in its own words, as a warning with the alert icon", () => {
    const rule = (o: PlacementOption) => at({ placement: placement(onSolana(), o) });
    expect(rule(fails("network_fee", 25))).toEqual({
      reason: "rule",
      tone: "warning",
      dot: null,
      text: "Fee needs a $25+ buy",
      detail: null,
      label: "Fee needs a $25+ buy",
      needsLook: true,
    });
    expect(rule(fails("costly", null, 1.2))?.text).toBe("Too costly: 1.20%");
    expect(rule(fails("halted"))?.text).toBe("Halted by the issuer");
    expect(rule(fails("too_large", 40))?.text).toBe("Fills up to $40");
    expect(rule(fails("unverified"))?.text).toBe("Address not verified");
    expect(rule(fails("bridged"))).toMatchObject({ text: "Bridged copy", tone: "warning", needsLook: true });
  });

  it("no market is a danger, named by the market's own status when the profile has one", () => {
    const none = view({
      grade: "none",
      comfortableUsd: null,
      limitUsd: null,
      buyCostPct: null,
      steps: [step(10, null, "NO_BUY_ROUTE"), step(100, null, "NO_BUY_ROUTE")],
    });
    expect(at({ placement: placement(fails("no_market")), profile: none })).toMatchObject({
      reason: "no_fill",
      tone: "danger",
      dot: "none",
      text: "No market here",
      needsLook: true,
    });
    const noSell = view({ grade: "none", comfortableUsd: null, buyCostPct: null, steps: [step(10, null, "NO_SELL_ROUTE"), step(100, null, "NO_SELL_ROUTE")] });
    expect(at({ placement: placement(fails("no_sale_back")), profile: noSell })?.text).toBe("Can't sell back");
    // The rule's words when the profile isn't there to name it.
    expect(at({ placement: placement(fails("no_market")), profile: undefined, lookup: "loading" })).toMatchObject({ text: "No market", tone: "danger" });
  });

  it("a profile that doesn't fill says so without a placement: a row out of sight asked for none", () => {
    const none = view({ grade: "none", comfortableUsd: null, buyCostPct: null, steps: [step(10, null, "NO_BUY_ROUTE"), step(100, null, "NO_BUY_ROUTE")] });
    expect(at({ profile: none })).toMatchObject({ reason: "no_fill", tone: "danger", text: "No market here", needsLook: true });
    // Fills at smaller sizes, not at this one: no status of its own.
    const over = view({ grade: "none", comfortableUsd: null, buyCostPct: 2.4, steps: [step(10, 0.3), step(100, 2.4)] });
    expect(at({ profile: over })).toMatchObject({ reason: "no_fill", tone: "danger", text: "Not buyable" });
  });

  it("a rule comes before the profile's verdict, and before any advice", () => {
    const none = view({ grade: "none", comfortableUsd: null, buyCostPct: null, steps: [step(10, null, "NO_BUY_ROUTE")] });
    expect(shown({ placement: placement(fails("unverified")), profile: none, advice: advice("above_limit") })).toBe("Address not verified");
  });
});

describe("2 to 4: the buy against the batch, and a cheaper chain", () => {
  it("2: a buy the token can't take", () => {
    expect(at({ advice: advice("above_limit") })).toMatchObject({
      reason: "above_limit",
      tone: "warning",
      dot: null,
      text: "Can't take $96 a buy",
      needsLook: true,
    });
  });

  it("3: the same issuer's token is cheaper on another chain", () => {
    const s = at({ placement: placement(onSolana(), fine()) });
    expect(s).toMatchObject({ reason: "cheaper_chain", tone: "warning", dot: null, text: "Cheaper on Solana", label: "Cheaper on Solana", needsLook: true });
  });

  it("3 doesn't speak for another issuer's token, the same chain, or a difference that reads the same", () => {
    expect(shown({ placement: placement(onSolana({ issuer: "xstocks" }), fine()) })).toBe("Deep · 0.35%");
    expect(shown({ placement: placement(onSolana({ chain: "ethereum" }), fine()) })).toBe("Deep · 0.35%");
    expect(shown({ placement: placement(onSolana({ costPct: { impact: 0.1, network: 0.1, funding: 0, total: 0.197 } }), fine()) })).toBe("Deep · 0.35%");
    expect(shown({ placement: placement(onSolana(), fine({ costPct: { impact: null, network: null, funding: null, total: null } })) })).toBe("Deep · 0.35%");
    // One the rules can't judge yet is not called dearer.
    expect(shown({ placement: placement(onSolana(), option({ state: "unmeasured", eligible: null, recommended: false })) })).toBe("Deep · 0.35%");
  });

  it("4: a dear buy, and one too small for the fee", () => {
    expect(at({ advice: advice("above_comfortable", 50) })).toMatchObject({
      reason: "above_comfortable",
      tone: "warning",
      text: "Costly at $96 a buy",
      needsLook: true,
    });
    expect(at({ advice: advice("below_fee_minimum", 120) })).toMatchObject({
      reason: "below_fee_minimum",
      tone: "warning",
      text: "Too small for the fee",
      needsLook: true,
    });
  });

  it("the order: can't take, then cheaper elsewhere, then dear", () => {
    const cheaper = placement(onSolana(), fine());
    expect(at({ placement: cheaper, advice: advice("above_limit") })?.reason).toBe("above_limit");
    expect(at({ placement: cheaper, advice: advice("above_comfortable") })?.reason).toBe("cheaper_chain");
    expect(at({ placement: cheaper, advice: advice("below_fee_minimum") })?.reason).toBe("cheaper_chain");
    expect(at({ advice: advice("above_comfortable"), profile: view({ stale: true }) })?.reason).toBe("above_comfortable");
    // "Not measured" advice is the profile's to say.
    expect(at({ advice: advice("unmeasured") })?.reason).toBe("ok");
  });
});

describe("5: not known yet", () => {
  const unknown = (profile: LiquidityView) => at({ profile });
  const empty = { steps: [], grade: "unknown" as const, comfortableUsd: null, limitUsd: null, testedUpToUsd: null, buyCostPct: null, checkedAt: null };

  it("measuring, with its place in the queue", () => {
    expect(unknown(view({ ...empty, queued: true, position: 2 }))).toEqual({
      reason: "unknown",
      tone: "muted",
      dot: "measuring",
      text: "Measuring…",
      detail: "#2 in queue",
      label: "Measuring… · #2 in queue",
      needsLook: false,
    });
  });

  it("not measured, outdated with its age, market closed", () => {
    expect(unknown(view(empty))).toMatchObject({ tone: "muted", dot: "unknown", text: "Not measured", detail: null });
    const old = view({ stale: true, checkedAt: new Date(Date.now() - 3 * 86_400_000).toISOString() });
    expect(unknown(old)).toMatchObject({ tone: "muted", dot: "stale", text: "Outdated", detail: "3d", label: "Outdated · 3d" });
    expect(unknown(view({ grade: "closed", comfortableUsd: null, buyCostPct: null }))).toMatchObject({
      reason: "unknown",
      tone: "muted",
      dot: "closed",
      text: "Market closed",
      needsLook: false,
    });
  });

  it("a question that got no answer says so, and one still asked says nothing yet", () => {
    expect(at({ profile: undefined, lookup: "failed" })).toMatchObject({ tone: "muted", dot: "failed", text: "Couldn't check", needsLook: false });
    expect(at({ profile: undefined, lookup: "ready" })?.text).toBe("Couldn't check");
    expect(at({ profile: undefined, lookup: "loading" })).toBeNull();
    // What the placement or the batch already says doesn't wait for the profile.
    expect(at({ profile: undefined, lookup: "loading", advice: advice("above_limit") })?.reason).toBe("above_limit");
  });

  it("comes after every warning", () => {
    const old = view({ stale: true });
    expect(at({ profile: old, placement: placement(onSolana(), fine()) })?.reason).toBe("cheaper_chain");
    expect(at({ profile: old, placement: placement(onSolana(), fails("network_fee", 25)) })?.reason).toBe("rule");
  });
});

describe("needs a look", () => {
  it("a row whose line warns, and a row at 0%", () => {
    expect(needsLook(at(), 1_000)).toBe(false);
    expect(needsLook(at(), 0)).toBe(true);
    expect(needsLook(null, 500)).toBe(false);
    expect(needsLook(null, 0)).toBe(true);
    expect(needsLook(at({ advice: advice("above_comfortable") }), 500)).toBe(true);
    expect(needsLook(at({ profile: view({ stale: true }) }), 500)).toBe(false);
  });
});

describe("in Ukrainian", () => {
  it("the same lines", () => {
    setLocale("uk");
    const uk = TRANSLATORS.uk;
    const say = (over: Partial<RowStatusInput>) => rowStatus({ chain: "ethereum", token: TOKEN, profile: view(), lookup: "ready", ...over }, uk)?.text;
    expect(say({ placement: placement(onSolana(), fine()) })).toBe("Дешевше в Solana");
    expect(say({ advice: advice("above_limit") })).toBe("Не вміщує 96\u00a0$ за покупку");
    expect(say({ advice: advice("below_fee_minimum") })).toBe("Замало для комісії");
  });
});
