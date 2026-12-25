import { lazy, type ComponentType, type SVGProps } from "react";
import {
  ActivityIcon,
  CalendarClockIcon,
  ChartColumnIcon,
  CoinsIcon,
  FuelIcon,
  PieChartIcon,
  PiggyBankIcon,
  RadioTowerIcon,
  ReceiptTextIcon,
  RefreshCwIcon,
  RepeatIcon,
  StarIcon,
  TrendingUpIcon,
  WalletIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Notice } from "@/components/common/notice";
import { useBaskets } from "@/hooks/use-baskets";
import { useOverview } from "@/hooks/use-overview";
import { useStrategies } from "@/hooks/use-strategies";
import { useT } from "@/lib/i18n";
import { pageFile } from "@/lib/page-file";
import { ChainHealth } from "./chain-health";
import { DepositAddresses } from "./deposit-addresses";
import { FeeSpend } from "./fee-spend";
import { GasList } from "./gas-list";
import { HoldingsMix } from "./holdings-mix";
import { HomeStatus } from "./home-status";
import type { WidgetId } from "./layout";
import { RecentBuys } from "./recent-buys";
import { StrategiesBrief } from "./strategies-brief";
import { NextBuys, PotsWaiting } from "./strategy-widgets";
import { TopMovers } from "./top-movers";
import { Watchlist } from "./watchlist";

function StatusWidget() {
  const t = useT();
  const overview = useOverview();
  if (overview.isError)
    return (
      <Notice
        role="alert"
        tone="danger"
        title={t("common.couldNotLoad")}
        detail={overview.error instanceof Error ? overview.error.message : undefined}
        actions={
          <Button variant="ghost" loading={overview.isFetching} onClick={() => void overview.refetch()}>
            <RefreshCwIcon data-icon="inline-start" />
            {t("common.tryAgain")}
          </Button>
        }
      />
    );
  // The skeleton is as tall as the block it stands for, so nothing below moves when the numbers arrive.
  return overview.data ? (
    <HomeStatus overview={overview.data} />
  ) : (
    <div className="@container">
      <Skeleton className="h-[32.625rem] rounded-3xl @3xl:h-[19.5rem]" role="status" aria-label={t("home.loadingSummary")} />
    </div>
  );
}

function NetworkWidget() {
  const overview = useOverview();
  return overview.data ? <ChainHealth chains={overview.data.chains} /> : null;
}

function StrategiesWidget() {
  const strategies = useStrategies();
  const baskets = useBaskets();
  return <StrategiesBrief strategies={strategies} baskets={baskets.data ?? []} />;
}

export interface WidgetDef {
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  Component: ComponentType;
}

/** Every block Home can show. Names and descriptions live in the translations under home.widget.<id>. */
export const WIDGETS: Record<WidgetId, WidgetDef> = {
  status: { icon: ActivityIcon, Component: StatusWidget },
  deposits: { icon: WalletIcon, Component: DepositAddresses },
  holdings: { icon: PieChartIcon, Component: HoldingsMix },
  strategies: { icon: RepeatIcon, Component: StrategiesWidget },
  recent: { icon: ReceiptTextIcon, Component: RecentBuys },
  network: { icon: RadioTowerIcon, Component: NetworkWidget },
  gas: { icon: FuelIcon, Component: GasList },
  watchlist: { icon: StarIcon, Component: Watchlist },
  // The chart library is only fetched once this block is on Home.
  buysChart: { icon: ChartColumnIcon, Component: lazy(() => pageFile(() => import("./buys-chart"))) },
  pots: { icon: PiggyBankIcon, Component: PotsWaiting },
  nextBuys: { icon: CalendarClockIcon, Component: NextBuys },
  feeSpend: { icon: CoinsIcon, Component: FeeSpend },
  movers: { icon: TrendingUpIcon, Component: TopMovers },
};
