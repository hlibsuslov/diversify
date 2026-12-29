import type { Strategy } from "@diversify/shared";
import { fingerprint, pickKnown } from "@/lib/drafts";
import { CALENDAR_FIELDS } from "./calendar-draft";
import { draftFromStrategy, emptyDraft, type StrategyDraft } from "./strategy-draft";

/**
 * Fingerprint of a saved strategy's settings as the form sees them, for its draft: a draft made from another fingerprint is stale.
 * The on/off switch is left out (it is not part of the form of a saved strategy), and so is the rotation start a basket strategy
 * only has as today's default, so a draft does not turn stale at midnight.
 */
export function strategyBase(s: Strategy): string {
  const { forwardEvm, forwardSolana, depositChains, depositWalletIds: _unsaved, laneTransfers: _createOnly, onClose: _noControl, ...d } = draftFromStrategy(s);
  // The other families' addresses and the deposit chains are in it only when there are some, so a strategy saved before them keeps its fingerprint (and its drafts).
  const others = {
    ...((forwardEvm || forwardSolana) && { forwardEvm, forwardSolana }),
    ...(depositChains.length > 0 && { depositChains }),
  };
  // The same for the fields of a calendar.
  const base: Partial<StrategyDraft> = { ...d };
  if (s.schedule.mode !== "calendar") for (const field of CALENDAR_FIELDS) delete base[field];
  return fingerprint({ ...base, ...others, enabled: null, rotationAnchor: s.allocation.mode === "rotation" ? d.rotationAnchor : "" });
}

/** Stored draft values back in the form's shape; anything else is dropped. */
export const sanitizeStrategyDraft = (raw: unknown): StrategyDraft | null => pickKnown(emptyDraft(), raw);

/** The fields where the form differs from where it started, so their errors show at once after a draft refills it. */
export function changedFields(draft: StrategyDraft, from: StrategyDraft): Set<keyof StrategyDraft> {
  return new Set((Object.keys(draft) as (keyof StrategyDraft)[]).filter((k) => JSON.stringify(draft[k]) !== JSON.stringify(from[k])));
}

/** The fields that decide where the money comes from and where purchases go. */
const ROUTING_FIELDS = ["walletId", "destMode", "forwardTo", "forwardEvm", "forwardSolana"] as const satisfies readonly (keyof StrategyDraft)[];

/**
 * A draft that would change the strategy's wallet or destination: it is never filled in on its own, only offered, so a quick
 * Save cannot send money somewhere the person did not look at.
 */
export function changesRouting(values: StrategyDraft, saved: StrategyDraft): boolean {
  return ROUTING_FIELDS.some((k) => values[k].trim() !== saved[k].trim());
}
