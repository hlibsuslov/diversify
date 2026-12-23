import { useMemo } from "react";
import { TrendingUpIcon } from "lucide-react";
import { marketFigures, NATIVE } from "@diversify/shared";
import { Skeleton } from "@/components/ui/skeleton";
import { ChainIcon } from "@/components/common/chain-icon";
import { Surface } from "@/components/common/section";
import { MarketValue } from "@/components/common/market-value";
import { ErrorState } from "@/components/common/states";
import { TokenIcon } from "@/components/common/token-icon";
import { useAnalytics } from "@/hooks/use-analytics";
import { formatPriceUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { useTokenLookups, type TokenRef } from "./use-token-lookups";
import { PriceChange, Widget, WidgetEmpty } from "./widget-parts";

const CHECKED = 8;
const SHOWN = 5;

/** Which of the tokens you hold moved most in the last 24 hours, by the market data in our token catalog. */
export function TopMovers() {
  const t = useT();
  const analytics = useAnalytics("30d", true);

  // The biggest holdings by value; native coins have no catalog entry, so they are left out.
  const held = useMemo<TokenRef[]>(() => {
    const byToken = new Map<string, TokenRef & { value: number }>();
    for (const s of analytics.data?.strategies ?? []) {
      // Real and test trades are never added up.
      if (s.mode !== analytics.data?.totals.mode) continue;
      for (const h of s.holdings) {
        if (!h.valueUsd || h.valueUsd <= 0 || h.token === NATIVE) continue;
        const chain = h.chain ?? s.chain;
        const key = `${chain}:${h.token}`;
        byToken.set(key, { chain, address: h.token, value: (byToken.get(key)?.value ?? 0) + h.valueUsd });
      }
    }
    return [...byToken.values()]
      .sort((a, b) => b.value - a.value)
      .slice(0, CHECKED)
      .map(({ chain, address }) => ({ chain, address }));
  }, [analytics.data]);

  const lookups = useTokenLookups(held);
  const changeOf = (l: (typeof lookups)[number]) => (l.token ? marketFigures(l.token).change.value : null);
  const movers = lookups
    .filter((l) => changeOf(l) !== null)
    .sort((a, b) => Math.abs(changeOf(b) ?? 0) - Math.abs(changeOf(a) ?? 0))
    .slice(0, SHOWN);
  const loading = analytics.isPending || (held.length > 0 && lookups.every((l) => l.pending));

  return (
    <Widget id="home-w-movers" title={t("home.widget.movers.name")} description={t("home.movers.desc")}>
      {loading ? (
        <Skeleton className="h-64 rounded-3xl" role="status" aria-label={t("home.movers.loading")} />
      ) : analytics.isError ? (
        <ErrorState error={analytics.error} onRetry={() => void analytics.refetch()} className="rounded-3xl" />
      ) : movers.length === 0 ? (
        <WidgetEmpty icon={TrendingUpIcon} title={t("home.movers.emptyTitle")} description={t("home.movers.emptyDesc")} />
      ) : (
        <Surface className="overflow-hidden">
          <ul className="grid grid-cols-1 divide-y divide-border/70 @2xl:grid-cols-2 @2xl:divide-y-0">
            {movers.map(({ ref, token }) => (
              <li key={`${ref.chain}:${ref.address}`} className="flex items-center gap-3.5 px-5 py-3.5 sm:px-6">
                <span className="relative shrink-0">
                  <TokenIcon chain={ref.chain} asset={ref.address} symbol={token?.symbol} size="lg" />
                  <ChainIcon chain={ref.chain} size={14} className="absolute -right-1 -bottom-1 rounded-full bg-card ring-2 ring-card" />
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <p className="truncate text-base font-semibold">{token?.symbol}</p>
                  <p className="truncate text-sm text-muted-foreground">{token?.name}</p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-0.5 text-right">
                  <PriceChange pct={token ? marketFigures(token).change.value : null} className="text-base" />
                  <p className="text-sm text-muted-foreground tabular-nums">
                    {token ? <MarketValue figure={marketFigures(token).price} chain={ref.chain} format={formatPriceUsd} /> : null}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </Surface>
      )}
    </Widget>
  );
}
