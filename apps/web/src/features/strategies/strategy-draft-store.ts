import type { Strategy } from "@diversify/shared";
import { fingerprint, pickKnown } from "@/lib/drafts";
import { draftFromStrategy, emptyDraft, type StrategyDraft } from "./strategy-draft";

/**
 * Fingerprint of a saved strategy's settings as the form sees them, for its draft: a draft made from another fingerprint is stale.
 * The on/off switch is left out (it is not part of the form of a saved strategy), and so is the rotation start a basket strategy
 * only has as today's default, so a draft does not turn stale at midnight.
 */
export function strategyBase(s: Strategy): string {
  const d = draftFromStrategy(s);
  return fingerprint({ ...d, enabled: null, rotationAnchor: s.allocation.mode === "rotation" ? d.rotationAnchor : "" });
}

/** Stored draft values back in the form's shape; anything else is dropped. */
export const sanitizeStrategyDraft = (raw: unknown): StrategyDraft | null => pickKnown(emptyDraft(), raw);

/** The fields where the form differs from where it started, so their errors show at once after a draft refills it. */
export function changedFields(draft: StrategyDraft, from: StrategyDraft): Set<keyof StrategyDraft> {
  return new Set((Object.keys(draft) as (keyof StrategyDraft)[]).filter((k) => JSON.stringify(draft[k]) !== JSON.stringify(from[k])));
}

/** The fields that decide where the money comes from and where purchases go. */
const ROUTING_FIELDS = ["walletId", "destMode", "forwardTo"] as const satisfies readonly (keyof StrategyDraft)[];

/**
 * A draft that would change the strategy's wallet or destination: it is never filled in on its own, only offered, so a quick
 * Save cannot send money somewhere the person did not look at.
 */
export function changesRouting(values: StrategyDraft, saved: StrategyDraft): boolean {
  return ROUTING_FIELDS.some((k) => values[k].trim() !== saved[k].trim());
}
