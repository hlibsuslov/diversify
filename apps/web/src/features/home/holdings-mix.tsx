import { useMemo, useState } from "react";
import { ChevronDownIcon, PieChartIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { heldTokens } from "./home-stats-model";
import { Widget, WidgetEmpty, WidgetLink } from "./widget-parts";
import { ErrorState } from "@/components/common/states";
import { ChainIcon } from "@/components/common/chain-icon";
import { TokenIcon } from "@/components/common/token-icon";
import { usePortfolio } from "@/hooks/use-portfolio";
import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";

const SHOWN = 8;

/** What the portfolio is made of, as shares only: no amounts, so the point stays steady accumulation. */
export function HoldingsMix() {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const portfolio = usePortfolio({});

  const slices = useMemo(() => (portfolio.data ? heldTokens(portfolio.data) : []), [portfolio.data]);
  const total = slices.reduce((n, m) => n + m.value, 0);

  const shown = expanded ? slices : slices.slice(0, SHOWN);
  const rest = slices.slice(SHOWN).reduce((n, m) => n + m.value, 0);

  return (
    <Widget id="home-mix" title={t("home.pulse.mix")} action={<WidgetLink to="/portfolio">{t("nav.portfolio")}</WidgetLink>}>
      {portfolio.isPending ? (
        <div className="flex flex-col gap-4 p-6" role="status" aria-label={t("home.holdings.loading")}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-6" />
          ))}
        </div>
      ) : portfolio.isError ? (
        <ErrorState error={portfolio.error} onRetry={() => void portfolio.refetch()} className="rounded-3xl" />
      ) : slices.length === 0 || total <= 0 ? (
        <WidgetEmpty icon={PieChartIcon} title={t("home.summary.holdingsEmpty")} />
      ) : (
        <div className="px-4 pt-2 pb-1 @md:px-5">
          <ul className="grid grid-cols-1 gap-x-12 gap-y-3 @2xl:grid-cols-2">
            {shown.map((m) => {
              const pct = (m.value / total) * 100;
              return (
                <li key={`${m.chain}:${m.token}`} className="grid grid-cols-[1.5rem_minmax(0,5rem)_minmax(0,1fr)_3.75rem] items-center gap-3 text-sm">
                  <span className="relative">
                    <TokenIcon chain={m.chain} asset={m.token} symbol={m.symbol} size="md" />
                    <ChainIcon chain={m.chain} size={12} className="absolute -right-1 -bottom-0.5 rounded-full bg-card ring-1 ring-card" />
                  </span>
                  <span className="truncate font-medium" title={m.symbol}>
                    {m.symbol}
                  </span>
                  <span className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                    <span className="block h-full min-w-px rounded-full bg-primary" style={{ width: `${pct}%` }} />
                  </span>
                  <span className="text-right font-medium tabular-nums">{formatPct(pct, { digits: 1 })}</span>
                </li>
              );
            })}
          </ul>
          {rest > 0 && (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
              className="group mt-2 flex min-h-9 w-full items-center justify-between rounded-lg text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="flex items-center gap-1">
                {expanded ? t("wallets.card.showLess") : t("home.holdings.more", { count: slices.length - SHOWN })}
                <ChevronDownIcon className="size-4 group-aria-expanded:rotate-180" aria-hidden="true" />
              </span>
              {!expanded && <span className="tabular-nums">{formatPct((rest / total) * 100, { digits: 1 })}</span>}
            </button>
          )}
        </div>
      )}
    </Widget>
  );
}
