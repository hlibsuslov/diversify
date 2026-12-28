import { useState } from "react";
import { ChevronDownIcon, CircleDollarSignIcon } from "lucide-react";
import { CASH, type SplitPreview, type Basket, type Strategy } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { TokenIcon } from "@/components/common/token-icon";
import { useStrategyReadiness } from "@/hooks/use-strategies";
import { formatPct, formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { tokenChain } from "./basket-mix";
import { nextBuyLabel, nextBuyShape } from "./overview-model";

/** The split is a model before quotes and fees. An asset can have a share and still be deferred at execution. */
export function SplitRows({ strategy, basket, preview }: { strategy: Strategy; basket: Basket | undefined; preview: SplitPreview }) {
  const t = useT();
  const { bought, equalBps } = nextBuyShape(preview.rows);
  const readiness = useStrategyReadiness(strategy.id);
  const [expanded, setExpanded] = useState(false);
  const limit = 4;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 text-sm">
        <span className="font-medium text-muted-foreground">{t("strategies.overview.estimate")}</span>
        <span className="text-lg font-semibold tracking-tight tabular-nums">{preview.batchUsd === null ? "—" : formatUsd(preview.batchUsd)}</span>
      </div>
      <ul
        aria-label={t("strategies.overview.estimate")}
        className="grid grid-cols-[minmax(0,auto)_minmax(2rem,1fr)_auto] items-center gap-x-3 gap-y-2.5 text-sm tabular-nums"
      >
        {bought.slice(0, expanded ? undefined : limit).map((r) => {
          const state = readiness.data?.assets.find((a) => a.token === r.token)?.state;
          const held = state && state !== "ready" ? state : null;
          return (
            <li key={r.token} className="col-span-full grid grid-cols-subgrid items-center">
              <span className="flex min-w-0 items-center gap-2 font-medium wrap-anywhere">
                {r.token === CASH ? (
                  <CircleDollarSignIcon className="size-6 shrink-0 text-muted-foreground" aria-hidden="true" />
                ) : (
                  <TokenIcon chain={tokenChain(strategy, basket, r.token)} asset={r.token} symbol={r.symbol} size="md" />
                )}
                <span>
                  {nextBuyLabel(r, t("baskets.bar.stablecoins"))}
                  {held && <span className="block text-xs font-normal text-muted-foreground">{t(`strategies.readiness.label.${held}`)}</span>}
                </span>
              </span>
              <span aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-muted">
                <span
                  className={cn("block h-full rounded-full", held ? "bg-muted-foreground/50" : "bg-chart-3")}
                  style={{ width: `${r.nextShareBps / 100}%` }}
                />
              </span>
              <span className="text-right font-medium">{formatPct(r.nextShareBps / 100, { digits: r.nextShareBps % 100 === 0 ? 0 : 2 })}</span>
            </li>
          );
        })}
      </ul>
      {bought.length > limit && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="relative z-10 w-full text-muted-foreground"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? t("strategies.overview.collapse")
            : equalBps === null
              ? t("strategies.cards.more", { count: bought.length - limit })
              : t.plural("strategies.overview.equalSplit", bought.length, { pct: formatPct(equalBps / 100, { digits: equalBps % 100 === 0 ? 0 : 1 }) })}
          <ChevronDownIcon className={cn(expanded && "rotate-180")} aria-hidden="true" />
        </Button>
      )}
      <p className="text-xs leading-relaxed text-muted-foreground">{t("strategies.overview.estimateNote")}</p>
    </div>
  );
}
