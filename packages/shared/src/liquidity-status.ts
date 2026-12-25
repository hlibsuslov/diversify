import { CHAINS, type ChainKey } from "./chains.ts";
import type { AssetReadinessState } from "./diagnostics.ts";
import type { TradabilityStatus } from "./tradability.ts";

/**
 * What a liquidity or readiness status means to the owner, and what they can do about it: one short label, one line of meaning,
 * one suggested action. Pure words over the engine's own statuses; it decides nothing (the engine's rules stay in tradability.ts,
 * asset-health.ts and placement.ts). The panel shows the same words through its translations, keyed by `key`
 * (docs/LIQUIDITY.md, "Statuses in the panel").
 */

/** ok: buys go on. waiting: normal, passes by itself. attention: it won't pass by itself; the owner may want to act. */
export type StatusTone = "ok" | "waiting" | "attention";

/**
 * What the owner can do. None of them changes a weight or moves money by itself: `change_placement` opens the basket, where the
 * owner picks another issuer or chain for the asset (by the placement rules) or removes it.
 */
export type StatusAction = "none" | "wait" | "change_placement" | "buy_smaller" | "top_up_native" | "check_connections" | "check_sources";

export const LIQUIDITY_STATUS_KEYS = [
  "buyable",
  "buyable_limited",
  "accumulating",
  "thin",
  "no_market",
  "no_buy_quote",
  "venue_refused",
  "no_sell",
  "market_closed",
  "no_reference",
  "provider_down",
  "halted",
  "restricted",
  "needs_gas",
  "deferred",
  "stale",
  "unknown",
] as const;
export type LiquidityStatusKey = (typeof LIQUIDITY_STATUS_KEYS)[number];

export interface LiquidityStatusAdvice {
  key: LiquidityStatusKey;
  tone: StatusTone;
  action: StatusAction;
  label: string;
  meaning: string;
  /** Null when there is nothing to do. */
  todo: string | null;
}

interface Entry {
  tone: StatusTone;
  action: StatusAction;
  label: string;
  /** `{chain}`: the chain's name, or "this chain". */
  meaning: string;
  todo: string | null;
}

/** The English words, also the panel's English translations (apps/web/src/lib/i18n/en.ts, `liquidity.status`; a test keeps them equal). */
export const LIQUIDITY_STATUS_TEXT: Record<LiquidityStatusKey, Entry> = {
  buyable: { tone: "ok", action: "none", label: "Buyable", meaning: "Quotes fill this size both ways.", todo: null },
  buyable_limited: {
    tone: "ok",
    action: "none",
    label: "Buyable, costly",
    meaning: "It fills, but a buy and sale back cost more than usual.",
    todo: null,
  },
  accumulating: { tone: "waiting", action: "none", label: "Accumulating", meaning: "Its share waits for a large enough buy.", todo: null },
  thin: {
    tone: "attention",
    action: "buy_smaller",
    label: "Thin market",
    meaning: "One buy moves the price past the strategy's limit.",
    todo: "It is tried again later, in slices once its depth is measured. To go faster, lower its weight or pick another issuer.",
  },
  no_market: {
    tone: "attention",
    action: "change_placement",
    label: "No market here",
    meaning: "Nobody trades this token on {chain}: no venue quotes a buy.",
    todo: "Pick another issuer or chain for it, or remove it from the basket.",
  },
  // From a measurement, not a buy: the engine reads every refusal of the token itself as "no buy route" (no route, a mint the venue
  // rejects, an amount below its minimum, a token account it can't open), so this one says less than no_market.
  no_buy_quote: {
    tone: "attention",
    action: "change_placement",
    label: "No market here",
    meaning: "No venue on {chain} quoted a buy at this size: no route, or the venue refused it.",
    todo: "If it stays so, pick another issuer or chain for it, or remove it from the basket.",
  },
  venue_refused: {
    tone: "attention",
    action: "wait",
    label: "Venue refused",
    meaning: "The venue refused this exact buy, often because it is too small.",
    todo: "It is tried again later; a larger buy may pass.",
  },
  no_sell: {
    tone: "attention",
    action: "change_placement",
    label: "Can't sell back",
    meaning: "A buy fills, but nothing quotes selling it back.",
    todo: "Pick another issuer or chain for it before buying more.",
  },
  market_closed: {
    tone: "waiting",
    action: "wait",
    label: "Market closed",
    meaning: "The stock's market is shut now.",
    todo: "Buys resume when the session opens.",
  },
  no_reference: {
    tone: "attention",
    action: "check_sources",
    label: "No share price",
    meaning: "No current share price to check the buy against.",
    todo: "Check the price sources in Settings.",
  },
  provider_down: {
    tone: "waiting",
    action: "check_connections",
    label: "Service unavailable",
    meaning: "A venue or node didn't answer. This says nothing about the token.",
    todo: "It is tried again by itself. If it lasts, check Networks & keys.",
  },
  halted: {
    tone: "attention",
    action: "wait",
    label: "Halted",
    meaning: "The issuer halted trading of this token.",
    todo: "Its money is kept until trading resumes.",
  },
  restricted: {
    tone: "attention",
    action: "change_placement",
    label: "Restricted",
    meaning: "This token can't be traded from this wallet.",
    todo: "Pick another issuer for it.",
  },
  needs_gas: {
    tone: "attention",
    action: "top_up_native",
    label: "Needs fee coin",
    meaning: "The wallet lacks the chain's coin for fees or the token's account.",
    todo: "Top up the wallet's fee coin.",
  },
  deferred: { tone: "waiting", action: "wait", label: "Set aside", meaning: "Set aside for now; it is checked again.", todo: null },
  stale: { tone: "waiting", action: "wait", label: "Outdated", meaning: "Its last measurement is old.", todo: "It is measured again when you look at it." },
  unknown: { tone: "waiting", action: "wait", label: "Not measured", meaning: "No measurement says either way yet.", todo: null },
};

/** A raw tradability status (get_tradability, the liquidity ladder) as an owner's status. */
export const TRADABILITY_STATUS_KEY: Record<TradabilityStatus, LiquidityStatusKey> = {
  TRADABLE: "buyable",
  TRADABLE_WITH_LIMITS: "buyable_limited",
  INSUFFICIENT_LIQUIDITY: "thin",
  EXCESSIVE_PRICE_IMPACT: "thin",
  NO_BUY_ROUTE: "no_buy_quote",
  NO_SELL_ROUTE: "no_sell",
  MARKET_CLOSED: "market_closed",
  REFERENCE_PRICE_UNAVAILABLE: "no_reference",
  STALE_DATA: "stale",
  PROVIDER_UNAVAILABLE: "provider_down",
  ACCESS_RESTRICTED: "restricted",
  HALTED: "halted",
  INSUFFICIENT_GAS: "needs_gas",
  UNKNOWN: "unknown",
};

const READINESS_KEY: Record<AssetReadinessState, LiquidityStatusKey> = {
  ready: "buyable",
  accumulating: "accumulating",
  awaiting_session: "market_closed",
  low_liquidity: "thin",
  needs_native: "needs_gas",
  no_reference_price: "no_reference",
  no_route: "no_market",
  deferred: "deferred",
  infrastructure_error: "provider_down",
};

/** The status key of a readiness state; the hold's code refines it where the state groups several (a refused quote isn't "no market"). */
export function readinessStatusKey(state: AssetReadinessState, holdCode?: string | null): LiquidityStatusKey {
  if (state === "no_route" && holdCode === "quote_rejected") return "venue_refused";
  if (state === "deferred" && holdCode === "halted") return "halted";
  return READINESS_KEY[state];
}

/** A raw status string as a key: unknown strings (an older or newer server) read as "unknown", never as a claim. */
export function tradabilityStatusKey(status: string): LiquidityStatusKey {
  return (TRADABILITY_STATUS_KEY as Record<string, LiquidityStatusKey | undefined>)[status] ?? "unknown";
}

export function liquidityStatusAdvice(key: LiquidityStatusKey, chain?: ChainKey | null): LiquidityStatusAdvice {
  const e = LIQUIDITY_STATUS_TEXT[key];
  const where = chain ? CHAINS[chain].name : "this chain";
  return { key, tone: e.tone, action: e.action, label: e.label, meaning: e.meaning.replace("{chain}", where), todo: e.todo };
}
