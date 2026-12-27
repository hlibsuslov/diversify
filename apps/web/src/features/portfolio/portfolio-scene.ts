import type { Part } from "@/components/common/page-scene";

/**
 * What the mascot does on the portfolio: it counts what there is once, as you come, and looks up at another strategy. The page is for analysis, so
 * otherwise it stands still, and it is neither glad about a profit nor sad about a loss.
 */
export function portfolioScene(view: {
  /** The strategy and the mode shown, once their figures are there. */
  scope: string;
  /** Nothing was bought there: there is nothing to count. */
  empty: boolean;
  /** The amounts are blurred: it doesn't look either. The mark covers its eyes with a film at that moment, so this one just stands so. */
  hidden: boolean;
}): Part {
  return {
    scene: view.empty ? "empty" : view.hidden ? "hidden" : "shown",
    arrives: [view.empty ? "look" : "count"],
    cues: [{ key: view.scope, acts: ["look"] }],
    doing: view.hidden && !view.empty ? { mood: "shy", still: true } : null,
    quiet: true,
  };
}
