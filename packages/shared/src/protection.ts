import { CHAINS, type ChainKey } from "./chains.ts";

/**
 * Protection modes: named sets of the limits a strategy already has (docs/adr/0008-execution-and-protection-modes.md). Picking one only
 * fills the strategy's own numbers in; nothing stores the mode, so a strategy whose numbers match no mode is Custom and stays as it is.
 *
 * Where the numbers come from (docs/research/2026-12-21-execution.md unless said otherwise):
 * - slippage: 380 simulations of 23 stocks up to 25 s after the quote paid at worst 34 bps less than it, so 0.5% covers ordinary drift.
 *   Five of about 180 Solana buys at 1% were refused at the swap even so, all of them stocks, all bought later at 1%.
 * - price impact: majors and gold on their home chains cost at most 0.32% one way at $10k (docs/research/2026-12-17-liquidity.md); stocks
 *   outside the US session cost 0 to 2.6%, and the ones past that 7% and more. 3% separates the two groups: a wider limit adds bad buys only.
 * - stock premium: issuers' prices of one share differ by 0.1 to 1%. The stock seen 4% above its share was bought within 2% by waiting,
 *   so no mode reaches 4%.
 * - network fee: a swap costs $0.10 to $0.17 on Ethereum and about $0.01 to $0.03 on BNB Smart Chain, so on Ethereum a tight share means a
 *   much larger smallest buy.
 * - retry: 10 minutes hold about five tries, 30 about nine, 60 about fifteen (engine/swap-retry.ts). Four of those five refused stocks
 *   were bought at the next try, 28 to 32 minutes later.
 */
export const PROTECTION_MODES = ["careful", "balanced", "persistent"] as const;
export type ProtectionMode = (typeof PROTECTION_MODES)[number];

export interface ProtectionLimits {
  slippagePct: number;
  maxImpactPct: number;
  maxFeePct: number;
  /** The most a stock may cost above its share price; null for a basket without stocks, whose stored limit is left alone. */
  stockPremiumPct: number | null;
  retryMinutes: number;
}

/** What the limits are for: whether the strategy may buy stocks, and the chain whose fees it pays (null: not known yet). */
export interface ProtectionContext {
  stocks: boolean;
  chain: ChainKey | null;
}

/** The limits of a mode. A basket of both kinds gets the stocks' numbers: they are never tighter than crypto's. */
export function protectionLimits(mode: ProtectionMode, { stocks, chain }: ProtectionContext): ProtectionLimits {
  const costlyGas = chain !== null && CHAINS[chain].costlyGas === true;
  switch (mode) {
    case "careful":
      return {
        slippagePct: 0.5,
        maxImpactPct: stocks ? 1 : 0.5,
        maxFeePct: costlyGas ? 1 : 0.5,
        stockPremiumPct: stocks ? 1 : null,
        retryMinutes: 10,
      };
    case "balanced":
      return { slippagePct: 1, maxImpactPct: 3, maxFeePct: 1, stockPremiumPct: stocks ? 2 : null, retryMinutes: 30 };
    case "persistent":
      return {
        slippagePct: stocks ? 1.5 : 1,
        maxImpactPct: 3,
        maxFeePct: costlyGas ? 3 : 2,
        stockPremiumPct: stocks ? 3 : null,
        retryMinutes: 60,
      };
  }
}

/** The mode whose limits these are exactly, or null (Custom). The stock premium counts only where stocks are bought. */
export function protectionModeOf(limits: ProtectionLimits, context: ProtectionContext): ProtectionMode | null {
  return (
    PROTECTION_MODES.find((mode) => {
      const m = protectionLimits(mode, context);
      return (
        m.slippagePct === limits.slippagePct &&
        m.maxImpactPct === limits.maxImpactPct &&
        m.maxFeePct === limits.maxFeePct &&
        m.retryMinutes === limits.retryMinutes &&
        (!context.stocks || m.stockPremiumPct === limits.stockPremiumPct)
      );
    }) ?? null
  );
}
