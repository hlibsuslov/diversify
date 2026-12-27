import type { Figure } from "@/components/common/mascot-play";
import type { Part } from "@/components/common/page-scene";

export type SectionTab = "strategies" | "baskets" | "tokens";

export const sectionTab = (pathname: string): SectionTab =>
  pathname.startsWith("/strategies/baskets") ? "baskets" : pathname.startsWith("/strategies/tokens") ? "tokens" : "strategies";

/** What the address of the token list keeps besides the search and the filters: turning a page or opening a token is no search. */
const NOT_A_FILTER = ["page", "size", "sort", "dir", "token"];
export function tokenSearch(search: string): string {
  const params = new URLSearchParams(search);
  for (const key of NOT_A_FILTER) params.delete(key);
  return params.toString();
}

/** What the mascot does in the section of strategies, one figure for its three tabs: the engine's work on the first, yours on the other two. */
export function sectionScene(view: {
  tab: SectionTab;
  /** How many strategies are on. */
  on: number;
  /** The emergency stop is on: none of them buys. */
  stopped: boolean;
  /** The step of a transaction under way. */
  step: Figure | null;
  /** What the token list is narrowed by; empty: nothing. */
  search: string;
}): Part {
  if (view.tab === "baskets") return { scene: "baskets", arrives: ["sign"], pastime: "sign" };
  if (view.tab === "tokens")
    return { scene: "tokens", arrives: ["look"], cues: [{ key: view.search, acts: ["look"] }], ...(view.search && { pastime: "look" as const }) };
  // It stops at once when the buys do. How they ended is told by the mark and the pop-ups.
  const doing = view.step && !view.stopped ? { mood: view.step } : null;
  const on = view.stopped ? 0 : view.on;
  if (on === 0) return { scene: "none", arrives: ["wait"], pastime: "wait", doing };
  return on === 1 ? { scene: "one", arrives: ["rest"], doing } : { scene: "several", arrives: ["juggle"], pastime: "juggle", doing };
}
