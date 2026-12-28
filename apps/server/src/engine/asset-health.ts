import { buysWithoutReference, type ChainKey, type PricingPolicy } from "@diversify/shared";
import type { AssetHoldDetail, AssetStatusRow, Store } from "../db/store.ts";
import { redactSecrets } from "../lib/redact.ts";
import { backoffMs, type FailureClass } from "./failure.ts";

/**
 * Whether each token can be bought on its chain right now. A token that fails for a reason of its own (no route, no reference
 * price, too thin a pool, a halt) is set aside: the scheduler plans no buy of it and the executor sends a buy already planned
 * back to the pot without asking the aggregator, until the next check is due. Its weight stays in the basket, so the strategy
 * catches up on it once it can be bought again. Consecutive failures double the wait (with jitter), up to a cap, so a token
 * that is gone for good costs a handful of quotes a day instead of one every few minutes. A confirmed buy clears it.
 *
 * A hold is per token, but some reasons are only reasons under a strategy's own rules: no share price (or a closed session) holds
 * nothing back for a policy that buys at the DEX price, and a premium over one strategy's limit says nothing to a strategy with a
 * higher one. Those are read against the strategy asking (blockedFor), so one strategy's rules never keep another off a token.
 */

const MINUTE = 60_000;
/** First wait and longest wait per reason. */
const POLICY: Record<string, { base: number; cap: number }> = {
  no_route: { base: 30 * MINUTE, cap: 24 * 60 * MINUTE },
  not_tradable: { base: 60 * MINUTE, cap: 24 * 60 * MINUTE },
  quote_rejected: { base: 30 * MINUTE, cap: 12 * 60 * MINUTE },
  low_liquidity: { base: 30 * MINUTE, cap: 12 * 60 * MINUTE },
  // The market's own conditions are waited out and looked at again (ADR 0008): one look is a quote, and a price that came back is
  // missed for at most the cap.
  price_impact: { base: 15 * MINUTE, cap: 2 * 60 * MINUTE },
  independent_price: { base: 15 * MINUTE, cap: 2 * 60 * MINUTE },
  premium: { base: 10 * MINUTE, cap: 60 * MINUTE },
  last_close_premium: { base: 30 * MINUTE, cap: 2 * 60 * MINUTE },
  venue_only: { base: 30 * MINUTE, cap: 6 * 60 * MINUTE },
  halted: { base: 30 * MINUTE, cap: 6 * 60 * MINUTE },
  no_reference_price: { base: 10 * MINUTE, cap: 2 * 60 * MINUTE },
  reference_diverged: { base: 10 * MINUTE, cap: 2 * 60 * MINUTE },
  session_closed: { base: 60 * MINUTE, cap: 24 * 60 * MINUTE },
  corporate_action: { base: 60 * MINUTE, cap: 6 * 60 * MINUTE },
  liquidity_unknown: { base: 10 * MINUTE, cap: 2 * 60 * MINUTE },
  simulation_failed: { base: 30 * MINUTE, cap: 12 * 60 * MINUTE },
  // After the swap was already tried again in place, or reverted on chain and cost its fee.
  swap_slippage: { base: 5 * MINUTE, cap: 2 * 60 * MINUTE },
  swap_route: { base: 5 * MINUTE, cap: 2 * 60 * MINUTE },
  swap_unknown: { base: 15 * MINUTE, cap: 6 * 60 * MINUTE },
  reverted: { base: 30 * MINUTE, cap: 12 * 60 * MINUTE },
};
const DEFAULT_POLICY = { base: 15 * MINUTE, cap: 6 * 60 * MINUTE };

/** Holds a buy that did not go through leaves behind. The owner may end them early; the others come from rules, which would say the same. */
export const RETRY_BY_HAND: ReadonlySet<string> = new Set([
  "price_impact",
  "independent_price",
  "quote_rejected",
  "no_route",
  "low_liquidity",
  "simulation_failed",
  "swap_slippage",
  "swap_route",
  "swap_unknown",
  "reverted",
]);

export interface AssetFailure {
  code: string;
  class: FailureClass;
  reason: string;
  /** A wait to use instead of the policy's (e.g. until the next market open). */
  untilMs?: number;
  detail?: AssetHoldDetail;
}

/** What of a strategy decides whether a hold applies to it. */
export interface HoldRules {
  pricingPolicy: PricingPolicy;
  stockRules: { maxPremiumPct: number | null; maxLastClosePremiumPct?: number | null | undefined };
  destination?: { mode: string; delivery?: string | undefined };
}

/** Holds that come from no current share price: a policy that buys at the DEX price without one isn't held back by them. */
export const REFERENCE_HOLDS = new Set(["session_closed", "no_reference_price"]);

/** Whether a token's hold keeps this strategy from buying it (see the class comment); null rules: any hold does. */
export function holdApplies(status: AssetStatusRow, rules: HoldRules | null): boolean {
  if (!rules) return true;
  if (REFERENCE_HOLDS.has(status.reasonCode ?? "") && buysWithoutReference(rules.pricingPolicy)) return false;
  if (status.reasonCode === "premium") {
    const found = status.detail?.premiumPct;
    const limit = rules.stockRules.maxPremiumPct;
    if (limit === null) return false;
    if (found !== undefined && found <= limit) return false;
  }
  // Only a venue that can't pay a third party fills the token: that holds back the strategies that never forward, no one else.
  if (status.reasonCode === "venue_only") return rules.destination?.mode === "forward" && rules.destination.delivery === "direct_or_defer";
  if (status.reasonCode === "last_close_premium") {
    // Only ANY_TIME_DEX checks against the last close, each strategy with its own limit.
    const limit = rules.stockRules.maxLastClosePremiumPct ?? null;
    if (!buysWithoutReference(rules.pricingPolicy) || limit === null) return false;
    const found = status.detail?.premiumPct;
    if (found !== undefined && found <= limit) return false;
  }
  return true;
}

export class AssetHealth {
  private store: Store;
  private random: () => number;

  constructor(store: Store, random: () => number = Math.random) {
    this.store = store;
    this.random = random;
  }

  get(chain: ChainKey, asset: string): AssetStatusRow | null {
    return this.store.getAssetStatus(chain, asset);
  }

  /** The status when the token is set aside right now, else null (never seen, recovered, or its next check is due). */
  blocked(chain: ChainKey, asset: string, now = Date.now()): AssetStatusRow | null {
    const s = this.store.getAssetStatus(chain, asset);
    return s && s.state === "unavailable" && s.nextCheckAt > now ? s : null;
  }

  /** As blocked, read against a strategy's own rules: a hold its policy or limits make no reason (see holdApplies) is none. */
  blockedFor(chain: ChainKey, asset: string, rules: HoldRules | null, now = Date.now()): AssetStatusRow | null {
    const s = this.blocked(chain, asset, now);
    return s && holdApplies(s, rules) ? s : null;
  }

  /**
   * Looks at tokens again at once: their holds for the given reasons end now (a change of the rules that made them, such as a
   * strategy's pricing policy or premium limit). The failure count stays: a token that fails again waits as long as it would have,
   * so changing a limit back and forth can't wear its backoff down. Returns the tokens released.
   */
  release(chain: ChainKey, assets: Iterable<string>, codes: ReadonlySet<string>, now = Date.now()): string[] {
    const out: string[] = [];
    for (const asset of new Set(assets)) {
      const s = this.blocked(chain, asset, now);
      if (!s || !codes.has(s.reasonCode ?? "")) continue;
      this.store.putAssetStatus({ ...s, nextCheckAt: now, updatedAt: new Date(now).toISOString() });
      out.push(asset);
    }
    return out;
  }

  recordFailure(chain: ChainKey, asset: string, f: AssetFailure, now = Date.now()): AssetStatusRow {
    const prev = this.store.getAssetStatus(chain, asset);
    // A failure while the token was already set aside (a buy planned before) does not double the wait again.
    const stillBlocked = prev?.state === "unavailable" && prev.nextCheckAt > now;
    const failures = stillBlocked ? prev.failures : (prev?.failures ?? 0) + 1;
    const policy = POLICY[f.code] ?? DEFAULT_POLICY;
    const wait = f.untilMs !== undefined ? Math.max(0, f.untilMs - now) : backoffMs(policy.base, failures, policy.cap, 0.1, this.random);
    // Still set aside: the wait stands as it was, unless a known end (the next open) is later.
    const nextCheckAt = stillBlocked ? Math.max(prev.nextCheckAt, f.untilMs ?? 0) : now + wait;
    const row: AssetStatusRow = {
      chain,
      asset,
      state: "unavailable",
      reasonCode: f.code,
      reason: redactSecrets(f.reason),
      errorClass: f.class,
      failures,
      nextCheckAt,
      lastFailureAt: new Date(now).toISOString(),
      lastSuccessAt: prev?.lastSuccessAt ?? null,
      updatedAt: new Date(now).toISOString(),
      detail: f.detail ?? null,
    };
    this.store.putAssetStatus(row);
    return row;
  }

  recordSuccess(chain: ChainKey, asset: string, now = Date.now()): void {
    const prev = this.store.getAssetStatus(chain, asset);
    if (prev?.state === "available" && prev.failures === 0 && prev.lastSuccessAt && now - Date.parse(prev.lastSuccessAt) < MINUTE) return;
    this.store.putAssetStatus({
      chain,
      asset,
      state: "available",
      reasonCode: null,
      reason: null,
      errorClass: null,
      failures: 0,
      nextCheckAt: 0,
      lastFailureAt: prev?.lastFailureAt ?? null,
      lastSuccessAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      detail: null,
    });
  }
}
