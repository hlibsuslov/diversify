import { type ProtectionContext, type ProtectionMode, protectionLimits, protectionModeOf } from "@diversify/shared";
import { normalizeDecimal } from "@/lib/format";
import type { StrategyDraft } from "./strategy-draft";

const num = (v: string) => (v.trim() === "" ? Number.NaN : Number(normalizeDecimal(v)));

/** The protection mode the draft's numbers are, or null: the owner's own (shown as Custom). */
export const modeOfDraft = (d: StrategyDraft, context: ProtectionContext): ProtectionMode | null =>
  protectionModeOf(
    {
      slippagePct: num(d.slippagePct),
      maxImpactPct: num(d.maxImpactPct),
      maxFeePct: num(d.maxFeePct),
      stockPremiumPct: num(d.stockPremium),
      retryMinutes: num(d.retryMinutes),
    },
    context,
  );

/** The fields a mode fills in. The stock premium is left alone where no stock is bought. */
export function modePatch(mode: ProtectionMode, context: ProtectionContext): Partial<StrategyDraft> {
  const l = protectionLimits(mode, context);
  return {
    slippagePct: String(l.slippagePct),
    maxImpactPct: String(l.maxImpactPct),
    maxFeePct: String(l.maxFeePct),
    retryMinutes: String(l.retryMinutes),
    ...(l.stockPremiumPct !== null && { stockPremium: String(l.stockPremiumPct) }),
  };
}
