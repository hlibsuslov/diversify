import { Suspense, useMemo } from "react";
import { LayoutDashboardIcon } from "lucide-react";
import { PageTitle } from "@/components/layout/sub-nav";
import { Skeleton } from "@/components/ui/skeleton";
import { useOverview } from "@/hooks/use-overview";
import { useT } from "@/lib/i18n";
import { CustomizeHome } from "./customize-dialog";
import { HeldCallout } from "./held-callout";
import { arrange, useHomeLayout, type WidgetId } from "./layout";
import { SetupChecklist } from "./setup-checklist";
import { WidgetEmpty } from "./widget-parts";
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

const STACK = "flex min-w-0 flex-col gap-8";

/**
 * Home is whatever the person chose to show (see layout.ts); the default is the original screen: the numbers, then
 * where to send money, what is running, what it holds and what just happened. Notices that need an answer (finish
 * setup, held executions) are not blocks and always come first.
 */
export default function HomePage() {
  const t = useT();
  const overview = useOverview();
  const items = useHomeLayout();
  const blocks = useMemo(() => arrange(items), [items]);
  return (
    <>
      <PageTitle>{t("nav.home")}</PageTitle>
      <div className="-my-2 flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <SetupChecklist />
        </div>
        <CustomizeHome />
      </div>
      {overview.data && <HeldCallout held={overview.data.counts.held} killSwitch={overview.data.killSwitch} live={overview.data.tradingMode === "live"} />}
      {blocks.length === 0 && <WidgetEmpty icon={LayoutDashboardIcon} title={t("home.customize.emptyTitle")} description={t("home.customize.emptyDesc")} />}
      {blocks.map((block) =>
        block.kind === "full" ? (
          <WidgetView key={block.item.id} id={block.item.id} />
        ) : (
          <div key={`columns-${block.left[0]?.id ?? ""}`} className="grid gap-8 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)] xl:gap-10">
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
    </>
  );
}
