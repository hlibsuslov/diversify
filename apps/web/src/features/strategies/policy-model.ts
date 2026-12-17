import {
  DEFAULT_PRICING_POLICY,
  nextPolicyBuy,
  type AssetReadiness,
  type PricingPolicy,
  type ReferenceCoverage,
  type StockBuyWindow,
  type StockWait,
} from "@diversify/shared";
import { formatPct, formatUsd, shortMiddle } from "@/lib/format";
import { tNow } from "@/lib/i18n";
import { spanText, utcTimeText } from "@/lib/market-time";

/** The cards in the order a person weighs them: the fast default first, the cautious ones after. */
export const POLICY_ORDER = [
  "ANY_TIME_DEX",
  "EXTENDED_HOURS",
  "STRICT_MARKET_HOURS",
  "ADAPTIVE",
  "TWENTY_FOUR_SEVEN_VERIFIED",
] as const satisfies readonly PricingPolicy[];

/** The policies that never buy without a verified price: the safest, and the ones that may wait hours or days. */
export const SAFEST_POLICIES: ReadonlySet<PricingPolicy> = new Set<PricingPolicy>(["STRICT_MARKET_HOURS", "TWENTY_FOUR_SEVEN_VERIFIED"]);

export const isRecommendedPolicy = (policy: PricingPolicy): boolean => policy === DEFAULT_PRICING_POLICY;

// ---------- The live "next buy" line ----------

/** When a policy's next stock buy could run: now (and how its price is checked), or from a minute on. */
export type NextBuy = { now: true; mode: "reference" | "dex" } | { now: false; at: Date };

/** What the policy would do now, from the clock and the sources the server says are configured. */
export function nextBuyOf(policy: PricingPolicy, now: Date, coverage: ReferenceCoverage): NextBuy {
  const next = nextPolicyBuy(policy, now, coverage);
  return next.now ? { now: true, mode: next.mode } : { now: false, at: next.at };
}

/** The same from the server's own reading of a strategy's window (readiness); null when it says nothing usable. */
export function nextBuyOfWindow(window: StockBuyWindow): NextBuy | null {
  if (window.mode !== "waits") return { now: true, mode: window.mode };
  const at = window.nextAt ? new Date(window.nextAt) : null;
  return at && !Number.isNaN(at.getTime()) ? { now: false, at } : null;
}

/** "Next buy could run: now, checked against the share price" / "…: 14:30 UTC (in 2 h 37 min)". */
export function nextBuyText(next: NextBuy, now: Date): string {
  if (next.now) return tNow(next.mode === "dex" ? "strategies.stockPolicy.next.dex" : "strategies.stockPolicy.next.reference");
  return tNow("strategies.stockPolicy.next.at", { when: utcTimeText(next.at, now), span: spanText(next.at.getTime() - now.getTime()) });
}

/** The time on a policy's card: "Now" or "14:30 UTC · 2 h 37 min". */
export function nextBuyShort(next: NextBuy, now: Date): string {
  if (next.now) return tNow("strategies.stockPolicy.nextShort.now");
  return tNow("strategies.stockPolicy.nextShort.at", { when: utcTimeText(next.at, now), span: spanText(next.at.getTime() - now.getTime()) });
}

// ---------- The premium example ----------

const pct = (value: number) => formatPct(value, { digits: Number.isInteger(value) ? 0 : 1 });

/** The premium a strategy's stock is waiting on right now, to use as the example in place of the made-up one. */
export function livePremium(waits: readonly StockWait[]): { symbol: string; premiumPct: number } | null {
  const wait = waits.find((w) => w.code === "premium" && w.premiumPct !== undefined);
  if (!wait || wait.premiumPct === undefined) return null;
  return { symbol: wait.symbol ?? shortMiddle(wait.token), premiumPct: wait.premiumPct };
}

/**
 * The example under the premium limit. With a real premium of the strategy's own stock it tells what the limit in the form does
 * to it; without one, the fixed example. `limit` is the form's value (null when blank or not a number).
 */
export function premiumExample(live: { symbol: string; premiumPct: number } | null, limit: number | null): string {
  if (!live || limit === null) return tNow("strategies.stockPolicy.example");
  const vars = { symbol: live.symbol, premium: pct(live.premiumPct), limit: pct(limit) };
  if (live.premiumPct <= limit) return tNow("strategies.stockPolicy.liveBuys", vars);
  // The smallest whole percent that lets this one through.
  return tNow("strategies.stockPolicy.liveWaits", { ...vars, needed: pct(Math.ceil(live.premiumPct)) });
}

// ---------- Why stocks wait, in one line ----------

const SESSION_CODES = new Set(["session", "session_closed"]);

const earliest = (waits: readonly StockWait[]): Date | null => {
  const times = waits.flatMap((w) => (w.nextCheckAt ? [new Date(w.nextCheckAt)] : [])).filter((d) => !Number.isNaN(d.getTime()));
  return times.length ? new Date(Math.min(...times.map((d) => d.getTime()))) : null;
};

/** The wait's code as one of the lines this panel knows how to say; "session" is not one under a policy that never waits for it. */
type Kind = "session" | "premium" | "lastClose" | "noPrice" | "minUsd" | "other";

function kindOf(wait: StockWait, policy: PricingPolicy): Kind {
  if (SESSION_CODES.has(wait.code)) return policy === "ANY_TIME_DEX" ? "other" : "session";
  if (wait.code === "premium" && wait.premiumPct !== undefined && wait.limitPct != null) return "premium";
  if (wait.code === "last_close_premium" && wait.premiumPct !== undefined && wait.limitPct != null) return "lastClose";
  if (wait.code === "no_reference_price") return "noPrice";
  if (wait.code === "independent_price" && wait.minUsd !== undefined) return "minUsd";
  return "other";
}

/**
 * One line on why a strategy's stock tokens wait, or null when none does. A single token is named with its numbers ("TSLAx premium
 * 3.2% > 2%"); several are counted ("3 stocks wait · for the session · 14:30 UTC"). Under ANY_TIME_DEX the session is never named
 * as a reason: it does not wait for one.
 */
export function stockWaitLine(waits: readonly StockWait[], policy: PricingPolicy, now: Date): string | null {
  const first = waits[0];
  if (!first) return null;
  const kinds = waits.map((w) => kindOf(w, policy));
  const at = earliest(waits);
  const time = at ? utcTimeText(at, now) : null;
  if (waits.length === 1) {
    const symbol = first.symbol ?? shortMiddle(first.token);
    switch (kinds[0]) {
      case "session":
        return time ? tNow("strategies.stockWait.session", { time }) : tNow("strategies.stockWait.other", { symbol });
      case "premium":
        return tNow("strategies.stockWait.premium", { symbol, premium: pct(first.premiumPct ?? 0), limit: pct(first.limitPct ?? 0) });
      case "lastClose":
        return tNow("strategies.stockWait.lastClose", { symbol, premium: pct(first.premiumPct ?? 0), limit: pct(first.limitPct ?? 0) });
      case "noPrice":
        return tNow("strategies.stockWait.noPrice", { symbol });
      case "minUsd":
        return tNow("strategies.stockWait.minUsd", { symbol, amount: formatUsd(Math.ceil((first.minUsd ?? 0) * 100) / 100) });
      default:
        return tNow("strategies.stockWait.other", { symbol });
    }
  }
  const count = tNow.plural("strategies.stockWait.many", waits.length);
  const same = kinds.every((k) => k === kinds[0]) && kinds[0] !== "other" ? kinds[0] : undefined;
  const why = same ? tNow(`strategies.stockWait.group.${same}`, { time: time ?? "" }) : time ? tNow("strategies.stockWait.group.next", { time }) : null;
  return why ? `${count} · ${why}` : count;
}

/** A hold's numbers on one token row ("premium 3.2% > 2%", "needs ≥ $1.67 per buy"); null when it has none to say. */
export function holdDetail(hold: AssetReadiness["hold"]): string | null {
  if (!hold) return null;
  if (hold.code === "premium" && hold.premiumPct !== undefined && hold.limitPct != null)
    return tNow("strategies.readiness.hold.premium", { premium: pct(hold.premiumPct), limit: pct(hold.limitPct) });
  if (hold.code === "last_close_premium" && hold.premiumPct !== undefined && hold.limitPct != null)
    return tNow("strategies.readiness.hold.lastClose", { premium: pct(hold.premiumPct), limit: pct(hold.limitPct) });
  if (hold.code === "independent_price" && hold.minUsd !== undefined)
    return tNow("strategies.readiness.hold.minUsd", { amount: formatUsd(Math.ceil(hold.minUsd * 100) / 100) });
  return null;
}
