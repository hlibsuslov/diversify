import { useState } from "react";
import { PageMascot } from "@/components/common/page-mascot";
import { useEngineNews } from "@/features/live/engine-news";
import type { FeedItem } from "@/hooks/use-activity-feed";
import { useBridgeOps } from "@/hooks/use-bridges";
import { activityScene, type ActivityView, isFelt } from "./activity-scene";

/** The last news it feels something about, also after the mark is done with it. */
function useFelt() {
  const { reaction } = useEngineNews();
  const [felt, setFelt] = useState(() => ({ reaction, id: 0 }));
  if (reaction && reaction !== felt.reaction && isFelt(reaction.mood)) setFelt({ reaction, id: felt.id + 1 });
  return felt.reaction && { mood: felt.reaction.mood, id: felt.id };
}

/** Stands at the left of the views' switch. `items`: undefined until the feed is there. */
export function ActivityMascot({ view, items, filter }: { view: ActivityView; items: readonly FeedItem[] | undefined; filter: string }) {
  const news = useFelt();
  const transfers = useBridgeOps().data ?? [];
  const part = items || view !== "feed" ? activityScene({ view, items: items ?? [], transfers, filter, news, now: Date.now() }) : null;
  return <PageMascot part={part} className="-my-2.5 -mr-1 -ml-2 size-17" />;
}
