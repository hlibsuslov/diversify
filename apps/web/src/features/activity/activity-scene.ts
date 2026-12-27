import { type BridgeOp, TERMINAL_STATUSES } from "@diversify/shared";
import type { Figure } from "@/components/common/mascot-play";
import type { Part } from "@/components/common/page-scene";
import { moveNews } from "@/features/live/toast-model";
import type { FeedItem } from "@/hooks/use-activity-feed";
import { transferPhase } from "./transfer-model";

export type ActivityView = "feed" | "transfers" | "log";

/** Good news is still news for this long. */
const NEWS_MS = 60 * 60_000;

/** The good news a line has; null for the rest: what went wrong is mourned once, when it happens, not on every visit. */
export function goodNews(item: FeedItem): Figure | null {
  switch (item.kind) {
    case "deposit":
      return item.deposit.status === "confirmed" && !item.deposit.lane ? "resume" : null;
    case "batch": {
      const { confirmed, total } = item.batch.buys;
      if (item.batch.health !== "completed") return null;
      return total > 1 && confirmed === total ? "happy" : "glad";
    }
    case "move":
      return moveNews(item.move.op) === "arrived" ? "glad" : null;
    case "execution":
      return item.execution.status === "confirmed" ? "glad" : null;
  }
}

export function goesOn(item: FeedItem): boolean {
  if (item.kind === "batch") return item.batch.health === "in_progress";
  if (item.kind === "move") return isMoving(item.move.op);
  return item.kind === "execution" && !TERMINAL_STATUSES.includes(item.execution.status);
}
const isMoving = (op: BridgeOp) => transferPhase(op) === "moving";

/** The news it feels something about. The rest (hello, eyes covered) is the mark's alone. */
const FELT: readonly Figure[] = ["resume", "glad", "happy", "partial", "check", "sad"];
export const isFelt = (mood: Figure): boolean => FELT.includes(mood);

/**
 * What the mascot does on the activity page: it reads. News is read first, then felt, so it follows the mark and the pop-up, which say it at
 * once, instead of doing the same beside them.
 */
export function activityScene(view: {
  view: ActivityView;
  items: readonly FeedItem[];
  transfers: readonly BridgeOp[];
  /** Type, chain and strategy it is narrowed by; empty: nothing. */
  filter: string;
  /** What the engine told last (engine-news.ts), and which one that is. */
  news: { mood: Figure; id: number } | null;
  now: number;
}): Part {
  const { items, filter, news } = view;
  if (view.view === "log") return { scene: "log", arrives: ["read"] };
  const feed = view.view === "feed";
  const newest = feed ? items[0] : undefined;
  const good = newest && view.now - Date.parse(newest.at) < NEWS_MS ? goodNews(newest) : null;
  const pastime = feed && filter && items.length === 0 ? "look" : (feed ? items.some(goesOn) : view.transfers.some(isMoving)) ? "wait" : null;
  return {
    scene: view.view,
    arrives: good ? ["read", good] : ["read"],
    cues: [
      { key: filter, acts: ["look"] },
      { key: String(news?.id ?? 0), acts: news ? ["read", news.mood] : [] },
    ],
    ...(pastime && { pastime }),
  };
}
