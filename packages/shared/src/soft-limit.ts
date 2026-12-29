/**
 * A limit in percent means cents on a buy of a few cents to a few dollars: 1.13% against a limit of 1% on $0.15 is $0.0002. So a percent
 * limit may be passed while the part above it costs at most one cent, and by at most half of the limit (ADR 0034).
 */
export const SMALL_CHANGE_USD = 0.01;
const MOST_OF_LIMIT = 1.5;

/** The limit a buy of `buyUsd` is held to, %. A buy whose value isn't known gets the plain limit. */
export function softLimitPct(limitPct: number, buyUsd: number | null): number {
  if (buyUsd === null || !(buyUsd > 0)) return limitPct;
  return Math.min(limitPct * MOST_OF_LIMIT, limitPct + (100 * SMALL_CHANGE_USD) / buyUsd);
}

/** The same for a limit that is a sum already (a buy's share of a batch's fee budget), USD. */
export const softAllowanceUsd = (allowanceUsd: number): number => Math.min(allowanceUsd * MOST_OF_LIMIT, allowanceUsd + SMALL_CHANGE_USD);
