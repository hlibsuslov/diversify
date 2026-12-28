import { Suspense, useMemo } from "react";
import { EmptyPage } from "@/components/common/states";
import { cn } from "@/lib/utils";
import { PAGE } from "@/components/layout/frame";
import { PageTitle } from "@/components/layout/sub-nav";
import { Skeleton } from "@/components/ui/skeleton";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useOverview } from "@/hooks/use-overview";
import { useT } from "@/lib/i18n";
import { CustomizeHome } from "./customize-dialog";
import { LaneStuckNotice } from "@/features/strategies/lane-transit";
import { AttentionNotice } from "./attention-notice";
import { BooksNotice } from "@/features/books/books-status";
import { LaneProposalNotice } from "@/features/strategies/lane-proposal";
import { HeldCallout } from "./held-callout";
import { RetryNotice } from "./retry-notice";
import { arrange, useHomeLayout, type WidgetId } from "./layout";
import { SetupChecklist } from "./setup-checklist";
import { WIDGETS } from "./widgets";

function WidgetView({ id }: { id: WidgetId }) {
  const t = useT();
  const { Component } = WIDGETS[id];
  return (
    <Suspense fallback={<Skeleton className="h-64 rounded-3xl" role="status" aria-label={t("common.loading")} />}>
      <Component />
    </Suspense>
  );
}

const STACK = "flex min-w-0 flex-col gap-5";
/** Tailwind's `xl`: from here Home shows compact blocks in two columns. */
const TWO_COLUMNS = "(min-width: 80rem)";

/**
 * Home is whatever the person chose to show (see layout.ts); the default is the original screen: the numbers, then
 * where to send money, what is running, what it holds and what just happened. Notices that need an answer (finish
 * setup, held executions) are not blocks and always come first.
 */
export default function HomePage() {
  const t = useT();
  const overview = useOverview();
  const items = useHomeLayout();
  const twoColumns = useMediaQuery(TWO_COLUMNS);
  // Narrower screens show the blocks one under another in the order they were arranged; the saved layout stays the
  // two-column one.
  const blocks = useMemo(() => (twoColumns ? arrange(items) : items.map((item) => ({ kind: "full" as const, item }))), [items, twoColumns]);
  return (
    <div className={cn(PAGE.wide, "gap-5 md:gap-5")}>
      <PageTitle>{t("nav.home")}</PageTitle>
      <div className="flex flex-col empty:hidden">
        {overview.data && <AttentionNotice failed24h={overview.data.counts.failed24h} />}
        <BooksNotice />
        <LaneStuckNotice />
        <LaneProposalNotice />
        {overview.data && <HeldCallout held={overview.data.counts.held} killSwitch={overview.data.killSwitch} live={overview.data.tradingMode === "live"} />}
        <RetryNotice />
      </div>
      <SetupChecklist />
      {blocks.length === 0 && <EmptyPage title={t("home.customize.emptyTitle")} description={t("home.customize.emptyDesc")} />}
      {blocks.map((block) =>
        block.kind === "full" ? (
          <WidgetView key={block.item.id} id={block.item.id} />
        ) : (
          <div key={`columns-${block.left[0]?.id ?? ""}`} className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] gap-5">
            <div className={STACK}>
              {block.left.map(({ id }) => (
                <WidgetView key={id} id={id} />
              ))}
            </div>
            <div className={STACK}>
              {block.right.map(({ id }) => (
                <WidgetView key={id} id={id} />
              ))}
            </div>
          </div>
        ),
      )}
      {/* A rare, page-wide action: centered at the end of the page, after the blocks it arranges. */}
      <div className="flex justify-center">
        <CustomizeHome />
      </div>
    </div>
  );
}
