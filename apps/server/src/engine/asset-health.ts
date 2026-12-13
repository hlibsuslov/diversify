import type { ChainKey } from "@diversify/shared";
import type { AssetStatusRow, Store } from "../db/store.ts";
import { redactSecrets } from "../lib/redact.ts";
import { backoffMs, type FailureClass } from "./failure.ts";

/**
 * Whether each token can be bought on its chain right now. A token that fails for a reason of its own (no route, no reference
 * price, too thin a pool, a halt) is set aside: the scheduler plans no buy of it and the executor sends a buy already planned
 * back to the pot without asking the aggregator, until the next check is due. Its weight stays in the basket, so the strategy
 * catches up on it once it can be bought again. Consecutive failures double the wait (with jitter), up to a cap, so a token
 * that is gone for good costs a handful of quotes a day instead of one every few minutes. A confirmed buy clears it.
 */

const MINUTE = 60_000;
/** First wait and longest wait per reason. */
const POLICY: Record<string, { base: number; cap: number }> = {
  no_route: { base: 30 * MINUTE, cap: 24 * 60 * MINUTE },
  not_tradable: { base: 60 * MINUTE, cap: 24 * 60 * MINUTE },
  quote_rejected: { base: 30 * MINUTE, cap: 12 * 60 * MINUTE },
  low_liquidity: { base: 30 * MINUTE, cap: 12 * 60 * MINUTE },
  price_impact: { base: 15 * MINUTE, cap: 6 * 60 * MINUTE },
  independent_price: { base: 15 * MINUTE, cap: 6 * 60 * MINUTE },
  premium: { base: 15 * MINUTE, cap: 6 * 60 * MINUTE },
  halted: { base: 30 * MINUTE, cap: 6 * 60 * MINUTE },
  no_reference_price: { base: 10 * MINUTE, cap: 2 * 60 * MINUTE },
  reference_diverged: { base: 10 * MINUTE, cap: 2 * 60 * MINUTE },
  session_closed: { base: 60 * MINUTE, cap: 24 * 60 * MINUTE },
  corporate_action: { base: 60 * MINUTE, cap: 6 * 60 * MINUTE },
  liquidity_unknown: { base: 10 * MINUTE, cap: 2 * 60 * MINUTE },
  simulation_failed: { base: 30 * MINUTE, cap: 12 * 60 * MINUTE },
  reverted: { base: 30 * MINUTE, cap: 12 * 60 * MINUTE },
};
const DEFAULT_POLICY = { base: 15 * MINUTE, cap: 6 * 60 * MINUTE };

export interface AssetFailure {
  code: string;
  class: FailureClass;
  reason: string;
  /** A wait to use instead of the policy's (e.g. until the next market open). */
  untilMs?: number;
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
    });
  }
}
