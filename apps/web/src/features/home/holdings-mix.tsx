import { useMemo } from "react";
import { PieChartIcon } from "lucide-react";
import type { ChainKey } from "@diversify/shared";
import { Skeleton } from "@/components/ui/skeleton";
import { SectionHead, Surface } from "@/components/common/section";
import { ErrorState } from "@/components/common/states";
import { TokenIcon } from "@/components/common/token-icon";
import { useAnalytics } from "@/hooks/use-analytics";
import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";

const SHOWN = 8;

interface Slice {
  chain: ChainKey;
  token: string;
  symbol: string;
  value: number;
}

/** What the portfolio is made of, as shares only: no amounts, so the point stays steady accumulation. */
export function HoldingsMix() {
  const t = useT();
  const analytics = useAnalytics("30d", true);

  const { slices, total } = useMemo(() => {
    const byToken = new Map<string, Slice>();
    for (const s of analytics.data?.strategies ?? []) {
      for (const h of s.holdings) {
        if (!h.valueUsd || h.valueUsd <= 0) continue;
        const key = `${s.chain}:${h.token}`;
        const prev = byToken.get(key);
        byToken.set(key, { chain: s.chain, token: h.token, symbol: h.symbol ?? "?", value: (prev?.value ?? 0) + h.valueUsd });
      }
    }
    const list = [...byToken.values()].sort((a, b) => b.value - a.value);
    return { slices: list, total: list.reduce((n, m) => n + m.value, 0) };
  }, [analytics.data]);

  const shown = slices.slice(0, SHOWN);
  const rest = slices.slice(SHOWN).reduce((n, m) => n + m.value, 0);

  return (
    <section aria-labelledby="home-mix" className="@container flex min-w-0 flex-col gap-4">
      <SectionHead id="home-mix" title={t("home.pulse.mix")} />
      {analytics.isPending ? (
        <Surface className="flex flex-col gap-4 p-6" role="status" aria-label={t("home.holdings.loading")}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-6" />
          ))}
        </Surface>
      ) : analytics.isError ? (
        <ErrorState error={analytics.error} onRetry={() => void analytics.refetch()} className="rounded-3xl" />
      ) : slices.length === 0 || total <= 0 ? (
        <Surface className="flex flex-col items-center gap-3 px-6 py-10 text-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <PieChartIcon className="size-5" aria-hidden="true" />
          </span>
          <p className="text-muted-foreground">{t("home.summary.nothingBought")}</p>
        </Surface>
      ) : (
        <Surface className="p-5 md:p-6">
          <ul className="grid grid-cols-1 gap-x-12 gap-y-3.5 @2xl:grid-cols-2">
            {shown.map((m) => {
              const pct = (m.value / total) * 100;
              return (
                <li
                  key={`${m.chain}:${m.token}`}
                  className="grid grid-cols-[1.5rem_minmax(0,5.5rem)_minmax(0,1fr)_3rem] items-center gap-3 text-sm sm:grid-cols-[1.5rem_minmax(0,6rem)_minmax(0,1fr)_3rem]"
                >
                  <TokenIcon chain={m.chain} asset={m.token} symbol={m.symbol} size="md" />
                  <span className="truncate font-medium">{m.symbol}</span>
                  <span className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                    <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.max(2, pct)}%` }} />
                  </span>
                  <span className="text-right font-medium tabular-nums">{formatPct(pct, { digits: pct < 1 ? 1 : 0 })}</span>
                </li>
              );
            })}
          </ul>
          {rest > 0 && (
            <p className="mt-4 flex justify-between border-t border-border/70 pt-3 text-sm text-muted-foreground">
              <span>{t("home.holdings.more", { count: slices.length - SHOWN })}</span>
              <span className="tabular-nums">{formatPct((rest / total) * 100, { digits: 0 })}</span>
            </p>
          )}
        </Surface>
      )}
    </section>
  );
}
