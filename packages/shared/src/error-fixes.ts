import { z } from "zod";
import type { Strategy } from "./api.ts";
import { errorCodeInfo, type ErrorFix } from "./error-codes.ts";
import type { FailureFacts } from "./failure-facts.ts";

/** Where in the panel each kind of fix is made. */
export const ERROR_FIX_PATH: Record<ErrorFix, string> = {
  rpc: "/settings/connections#rpc",
  connections: "/settings/connections",
  cross_chain: "/settings/cross-chain",
  trading_mode: "/settings/trading#trading-mode",
  strategy: "/strategies",
  basket: "/strategies/baskets",
  wallets: "/wallets",
  destinations: "/wallets/destinations",
  vault: "/wallets/security",
};

/** The strategy settings a fix may open, by their API names. Nothing that moves money elsewhere (wallet, destination) is here. */
export const FIX_SETTINGS = {
  slippageBps: "bps",
  maxPriceImpactBps: "bps",
  maxFeePct: "pct",
  maxTradeUsd: "usd",
  minTradeUsd: "usd",
  dailyCapUsd: "usd",
  minLiquidityUsd: "usd",
  "stockRules.maxPremiumPct": "pct",
  "stockRules.maxLastClosePremiumPct": "pct",
  pricingPolicy: null,
  retryMinutes: "min",
  protectionMode: null,
} as const;
export const FixSetting = z.enum(Object.keys(FIX_SETTINGS) as [keyof typeof FIX_SETTINGS, ...(keyof typeof FIX_SETTINGS)[]]);
export type FixSetting = z.infer<typeof FixSetting>;

/** What each fix does and what it costs, in one phrase each; {value} is the suggested value. The panel has the same table in Ukrainian. */
export const FIX_TEXT = {
  wait_retry: { title: "Wait", tradeoff: "The engine tries again by itself; your money stays put." },
  wait_session: { title: "Wait for the US session", tradeoff: "Prices usually come closest to the share then; the money waits in the pot." },
  wait_gather: { title: "Let the money gather", tradeoff: "One larger buy costs less than several small ones; it happens later." },
  longer_retry: { title: "Keep trying longer", tradeoff: "Tries again within the same limits for up to {value}; the buy may come later." },
  protection_mode: { title: "Choose a wider protection mode", tradeoff: "Sets the limits together; buys go through more often, sometimes at a worse price." },
  raise_slippage: { title: "Raise the slippage limit", tradeoff: "More buys go through, but each may fill up to {value} worse than quoted." },
  raise_impact: { title: "Raise the price impact limit", tradeoff: "The buy goes through, but may move the price against you by up to {value}." },
  smaller_buys: { title: "Buy in smaller parts", tradeoff: "Caps every token's buy, not only this one's; more network fees and more time." },
  larger_buys: { title: "Raise the smallest buy", tradeoff: "Applies to every token: the route's fixed cost weighs less; buys come less often." },
  raise_premium: { title: "Raise the premium limit", tradeoff: "You buy sooner, but pay up to {value} above the share price." },
  raise_fee: { title: "Raise the fee limit", tradeoff: "You buy sooner, but up to {value} of each buy goes to network fees." },
  lower_min_trade: { title: "Lower the smallest buy", tradeoff: "Buys sooner; fees take a larger share." },
  lower_liquidity: { title: "Lower the pool minimum", tradeoff: "Allows a thinner pool, which is easier to move." },
  daily_cap: { title: "Change the daily cap", tradeoff: "More can be bought in one day; without a change it resumes tomorrow." },
  pricing_hours: { title: "Change when stocks are bought", tradeoff: "Buys outside the US session often cost more." },
  add_gas: { title: "Add coin for network fees", tradeoff: "One small top-up clears every buy that waits for it." },
  add_funds: { title: "Add money to the wallet", tradeoff: "The wallet holds less than this needs." },
  unlock_vault: { title: "Unlock the vault", tradeoff: "Everything that waits for a signature goes on at once." },
  other_issuer: { title: "Choose another issuer", tradeoff: "The same share from a different issuer, with its own pools and price." },
  replace_token: { title: "Replace the token", tradeoff: "Ends the failures; the basket changes." },
  open_transfer: { title: "Open the transfer", tradeoff: "Money is in transit; resume the transfer or settle it there." },
  open: { title: "Open where it is set", tradeoff: "It does not clear by itself." },
} as const;
export const FixId = z.enum(Object.keys(FIX_TEXT) as [keyof typeof FIX_TEXT, ...(keyof typeof FIX_TEXT)[]]);
export type FixId = z.infer<typeof FixId>;

export const ErrorFixOption = z.object({
  id: FixId,
  /** The one to take first. Exactly one of a list is. */
  best: z.boolean(),
  title: z.string(),
  tradeoff: z.string(),
  /** The setting it opens. `suggested` is in the API's own unit and is only a prefill: nothing changes until the owner saves it. */
  setting: z
    .object({
      field: FixSetting,
      unit: z.enum(["bps", "pct", "usd", "min"]).nullable(),
      current: z.number().nullable(),
      suggested: z.number().nullable(),
    })
    .nullable(),
  /** The page of the panel that opens on it; null when there is nothing to open (waiting). */
  href: z.string().nullable(),
});
export type ErrorFixOption = z.infer<typeof ErrorFixOption>;

/** What the suggestion needs to know about the strategy the failures belong to. */
export interface FixContext {
  strategyId: string;
  basketId: string | null;
  /** How many buys of the token that fails most ran into it; the attempts of one buy count once. */
  repeats: number;
  /** Most of the failures came outside the regular US session (only told for a stock). */
  outsideSession: boolean;
  /** The same share is known from another issuer on this chain. */
  otherIssuers: boolean;
  /** The smallest buy whose network fee fits the fee limit on every chain the strategy buys on, USD; null when that is not known. */
  feeFloorUsd: number | null;
  /** The strategy's settings now, by API name: null is "no limit". */
  settings: Partial<Record<FixSetting, number | null>>;
}

/** A transfer that stopped with money in transit: open until its owner settles it, never by age or by another transfer's success. */
export const MONEY_IN_TRANSIT = "DVF-BRG-005";

/** From this many failed buys of one token on, waiting alone is no longer the first advice. */
const REPEATED = 3;
/** The highest limits a suggestion ever names; past them another token is the better answer. */
/** In production 4 of 5 buys refused at their swap went through at the same limit 28 to 32 minutes later (docs/research/2026-12-21-execution.md). */
const LONGEST_RETRY_MIN = 60;
/** 0.5% covers ordinary drift only; below this the Balanced mode is wider (protection.ts). */
const BALANCED_SLIPPAGE_BPS = 100;
const CEILING = { slippageBps: 300, maxPriceImpactBps: 500, maxFeePct: 10, premiumPct: 10 } as const;
/** The largest smallest-buy a suggestion names: engine/buy-checks.ts blames a fixed cost up to $1, which a 0.5% limit carries at $200. */
const MIN_TRADE_CEILING_USD = 200;

/**
 * Whether a suggestion (or a link that says it is one) may name this value: no limit looser than the ceilings, a buy cap only lowered,
 * a smallest buy no batch would reach never, the pool minimum at most halved. What is refused can still be typed by hand.
 */
export function suggestionAllowed(field: FixSetting, value: number, current: number | null): boolean {
  if (!(value > 0)) return false;
  switch (field) {
    case "slippageBps":
    case "maxPriceImpactBps":
    case "maxFeePct":
      return value <= CEILING[field];
    case "stockRules.maxPremiumPct":
    case "stockRules.maxLastClosePremiumPct":
      return value <= CEILING.premiumPct;
    case "minLiquidityUsd":
      return current === null || value >= current / 2;
    case "maxTradeUsd":
      return current === null || value < current;
    case "minTradeUsd":
      return value <= Math.max(MIN_TRADE_CEILING_USD, current ?? 0);
    case "retryMinutes":
      return value <= LONGEST_RETRY_MIN;
    // Only ever opened, never filled in.
    case "dailyCapUsd":
    case "protectionMode":
    case "pricingPolicy":
      return false;
  }
}

/** The settings of a strategy that a suggestion may name, by API name. */
export const fixSettingsOf = (s: Pick<Strategy, (typeof OWN_SETTINGS)[number] | "stockRules">): FixContext["settings"] => ({
  ...Object.fromEntries(OWN_SETTINGS.map((k) => [k, s[k]])),
  "stockRules.maxPremiumPct": s.stockRules.maxPremiumPct,
  "stockRules.maxLastClosePremiumPct": s.stockRules.maxLastClosePremiumPct,
});
const OWN_SETTINGS = ["retryMinutes", "slippageBps", "maxPriceImpactBps", "maxFeePct", "maxTradeUsd", "minTradeUsd", "dailyCapUsd", "minLiquidityUsd"] as const;

const SLIPPAGE_STEPS = [50, 100, 150, 200, 300] as const;

const editPath = (page: string, id: string) => `${page}?edit=${encodeURIComponent(id)}`;

/** A limit the measured value passes with a little room, rounded up to `step` percent. */
const roomFor = (measuredPct: number, step = 0.5) => Math.ceil(Number(((measuredPct * 1.1) / step).toFixed(6))) * step;
/** "4.5%" or "$90": a value in the API's unit as a person reads it. */
export const fixValueText = (value: number, unit: "bps" | "pct" | "usd" | "min" | null): string =>
  unit === "min" ? `${value} min` : unit === "usd" ? `$${value.toLocaleString("en-US")}` : `${unit === "bps" ? value / 100 : value}%`;
/** Dollars rounded down (or up) to two leading digits, whole dollars below 100: 437 reads as 430 (440). */
function roundUsd(usd: number, round: "floor" | "ceil"): number {
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(usd)) - 1);
  return Math[round](usd / unit) * unit;
}

/**
 * One to three things the owner can do about a failure that repeats, the best one marked. Pure: from what the failure measured, how often
 * it repeats and the strategy's settings now; without a strategy there is nothing of it to change. It proposes, never applies, and says so when waiting is best.
 */
export function suggestFixes(code: string, facts: FailureFacts | null, ctx: FixContext | null): ErrorFixOption[] {
  const info = errorCodeInfo(code);
  const text = (id: FixId) => ({ id, best: false, ...FIX_TEXT[id] });
  // Money in transit waits for its owner whoever's transfer it is: also a bridge of the owner's, or of a strategy closed since.
  if (info.code === MONEY_IN_TRANSIT)
    return [
      { ...text("open_transfer"), best: true, setting: null, href: `/activity?transfers=1${ctx ? `&strategy=${encodeURIComponent(ctx.strategyId)}` : ""}` },
    ];
  if (!ctx) return [];
  const wait = (id: "wait_retry" | "wait_session" | "wait_gather" = "wait_retry"): ErrorFixOption => ({ ...text(id), setting: null, href: null });
  const setting = (id: FixId, field: FixSetting, suggested: number | null): ErrorFixOption => {
    const unit = FIX_SETTINGS[field];
    return {
      ...text(id),
      tradeoff: FIX_TEXT[id].tradeoff.replace("{value}", suggested === null ? "" : fixValueText(suggested, unit)),
      setting: { field, unit, current: ctx.settings[field] ?? null, suggested },
      href: `${editPath(ERROR_FIX_PATH.strategy, ctx.strategyId)}&set=${field}${suggested === null ? "" : `&value=${suggested}`}`,
    };
  };
  /** A raised limit, unless it is not set, already lets the measured value through, or would pass the ceiling. */
  const raise = (id: FixId, field: FixSetting, suggested: number | null): ErrorFixOption[] => {
    const now = ctx.settings[field];
    return suggested !== null && typeof now === "number" && suggested > now && suggestionAllowed(field, suggested, now) ? [setting(id, field, suggested)] : [];
  };
  const inBasket = (id: "other_issuer" | "replace_token"): ErrorFixOption => ({
    ...text(id),
    setting: null,
    href: ctx.basketId ? editPath(ERROR_FIX_PATH.basket, ctx.basketId) : ERROR_FIX_PATH.basket,
  });
  const otherToken = inBasket(ctx.otherIssuers ? "other_issuer" : "replace_token");
  const choose = (options: ErrorFixOption[]): ErrorFixOption[] => options.slice(0, 3).map((o, i) => ({ ...o, best: i === 0 }));
  const repeated = ctx.repeats >= REPEATED;
  const measured = facts?.measured ?? null;

  const longer = raise("longer_retry", "retryMinutes", LONGEST_RETRY_MIN);

  switch (info.code) {
    case "DVF-BUY-004": {
      const now = ctx.settings.slippageBps;
      const next = typeof now === "number" ? (SLIPPAGE_STEPS.find((s) => s > now) ?? null) : null;
      const higher = raise("raise_slippage", "slippageBps", next);
      if (!repeated) return choose([wait(), ...higher]);
      const tight = typeof now === "number" && now < BALANCED_SLIPPAGE_BPS;
      return choose([...(tight ? [setting("protection_mode", "protectionMode", null), ...longer] : [...longer, ...higher]), otherToken, wait()]);
    }
    // Tried again around the venue that failed: more time helps before another token does.
    case "DVF-BUY-005":
      return choose(repeated ? [...longer, otherToken, wait()] : [wait(), otherToken]);
    case "DVF-BUY-008": {
      const higher = raise("raise_impact", "maxPriceImpactBps", measured === null ? null : Math.round(roomFor(measured) * 100));
      const size = facts?.buyUsd && facts.allowed && measured ? roundUsd((facts.buyUsd * facts.allowed * 0.9) / measured, "floor") : null;
      const max = ctx.settings.maxTradeUsd;
      // The cap holds for every token. Under the strategy's smallest buy, or the smallest its fee limit allows, it would stop them all.
      const least = ctx.feeFloorUsd === null ? null : Math.max(1, ctx.settings.minTradeUsd ?? 0, ctx.feeFloorUsd);
      const smaller =
        size !== null && least !== null && size >= least && suggestionAllowed("maxTradeUsd", size, max ?? null)
          ? [setting("smaller_buys", "maxTradeUsd", size)]
          : [];
      return choose(repeated ? [...smaller, ...higher, otherToken] : [wait(), ...smaller, ...higher]);
    }
    case "DVF-BUY-009": {
      const floor = ctx.settings.minLiquidityUsd;
      // Lowered by at most half: a pool much thinner than what the owner asked for is another token's case.
      const pool = measured === null ? null : roundUsd(measured, "floor");
      const lower =
        pool !== null && typeof floor === "number" && pool < floor && suggestionAllowed("minLiquidityUsd", pool, floor)
          ? [setting("lower_liquidity", "minLiquidityUsd", pool)]
          : [];
      return choose([otherToken, ...lower, wait()]);
    }
    case "DVF-BUY-010":
      return choose([wait("wait_session"), setting("pricing_hours", "pricingPolicy", null)]);
    case "DVF-BUY-011": {
      const field = facts?.limit === "last_close_premium" ? "stockRules.maxLastClosePremiumPct" : "stockRules.maxPremiumPct";
      const higher = raise("raise_premium", field, measured === null ? null : roomFor(measured, 1));
      // Paying above the share is the owner's call and comes last. Seen in production (2026-12, IBMx): 12 misses at 3.9-4.1% over a 2%
      // limit ended with the same share bought from another issuer.
      const patience = wait(ctx.outsideSession ? "wait_session" : "wait_retry");
      return choose([...(repeated && ctx.otherIssuers && !ctx.outsideSession ? [otherToken, patience] : [patience, otherToken]), ...higher]);
    }
    case "DVF-BUY-016": {
      const from = facts?.passesFromUsd ?? null;
      if (from === null) return choose(repeated ? [otherToken, wait()] : [wait()]);
      const size = roundUsd(from, "ceil");
      const max = ctx.settings.maxTradeUsd;
      const now = ctx.settings.minTradeUsd ?? null;
      const fits = size > (now ?? 0) && suggestionAllowed("minTradeUsd", size, now) && (typeof max !== "number" || size <= max);
      return choose([wait("wait_gather"), ...(fits ? [setting("larger_buys", "minTradeUsd", size)] : [])]);
    }
    // Every token of the wallet waits for the same coin or the same lock: one thing to do, whatever failed.
    case "DVF-FND-002":
      return choose([{ ...text("add_gas"), setting: null, href: ERROR_FIX_PATH.wallets }]);
    case "DVF-FND-001":
      return choose([{ ...text("add_funds"), setting: null, href: ERROR_FIX_PATH.wallets }]);
    case "DVF-TX-001":
      return choose([{ ...text("unlock_vault"), setting: null, href: ERROR_FIX_PATH.vault }]);
    case "DVF-FND-003":
      return choose([wait("wait_gather"), ...raise("raise_fee", "maxFeePct", facts?.limit === "fee" && measured !== null ? roomFor(measured) : null)]);
    case "DVF-FND-004": {
      if (facts?.limit === "daily_cap") return choose([wait(), setting("daily_cap", "dailyCapUsd", null)]);
      if (facts?.limit === "global_daily_cap") return choose([wait(), { ...text("daily_cap"), setting: null, href: "/settings/trading#limits" }]);
      const min = ctx.settings.minTradeUsd;
      const lower = facts?.limit === "min_trade" && measured !== null && measured >= 1 && typeof min === "number" && measured < min;
      return choose([wait("wait_gather"), ...(lower ? [setting("lower_min_trade", "minTradeUsd", roundUsd(measured, "floor"))] : [])]);
    }
    case "DVF-BUY-013":
      return choose(ctx.outsideSession ? [wait("wait_session"), otherToken] : repeated ? [otherToken, wait()] : [wait()]);
    // The token or its route is the trouble: worth waiting for once or twice, not for weeks.
    case "DVF-BUY-001":
    case "DVF-BUY-002":
    case "DVF-BUY-006":
    case "DVF-BUY-007":
    case "DVF-BUY-012":
    case "DVF-BUY-014":
    case "DVF-TX-006":
      return choose(repeated ? [otherToken, wait()] : [wait(), otherToken]);
  }
  const place: ErrorFixOption[] = info.fixIn
    ? [
        {
          ...text("open"),
          setting: null,
          href: info.fixIn === "strategy" ? editPath(ERROR_FIX_PATH.strategy, ctx.strategyId) : ERROR_FIX_PATH[info.fixIn],
        },
      ]
    : [];
  return choose(info.next === "retries" ? [wait(), ...place] : place);
}
