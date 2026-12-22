import { normalizeAsset, type Strategy } from "@diversify/shared";
import { draftFromStrategy, type StrategyDraft } from "./strategy-draft";

/**
 * The creation form of a new strategy with the original's settings. It is a new strategy in everything else: its own address on
 * the original's chain, switched off, moving nothing between chains. Money, deposits and history belong to the original only.
 */
export function copyStrategyDraft(s: Strategy, name: string): StrategyDraft {
  const d = draftFromStrategy(s);
  // The book keeps addresses normalized and a new strategy's address must be in it: the same address spelled otherwise would be refused.
  const address = (a: string) => (a ? normalizeAsset(s.chain, a) : "");
  return {
    ...d,
    forwardTo: address(d.forwardTo),
    forwardEvm: d.forwardEvm.toLowerCase(),
    name,
    enabled: false,
    addressMode: "new",
    newChain: s.chain,
    walletId: "",
    laneTransfers: false,
    onClose: s.onClose,
  };
}
