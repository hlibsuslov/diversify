import { useLocation } from "react-router";
import { PageMascot } from "@/components/common/page-mascot";
import { useEngineNews } from "@/features/live/engine-news";
import { useOverview } from "@/hooks/use-overview";
import { useSettings } from "@/hooks/use-settings";
import { sectionScene, sectionTab, tokenSearch } from "./section-scene";

/** Beside the switch between strategies and baskets, on its left, the one side that is free on every tab, and as tall as the row allows. It stays while they change. */
export function SectionMascot() {
  const { pathname, search } = useLocation();
  const counts = useOverview({ poll: false }).data?.counts;
  const settings = useSettings().data;
  const { step } = useEngineNews();
  const tab = sectionTab(pathname);
  if (!counts || !settings) return null;
  const part = sectionScene({ tab, on: counts.activeStrategies, stopped: settings.killSwitch, step, search: tokenSearch(search) });
  return <PageMascot part={part} className="absolute z-10 right-[calc(50%+10.75rem)] -bottom-2.5 size-20" />;
}
