import { Badge } from "@/components/ui/badge";
import { TokenAmount } from "@/components/common/token-amount";
import { TokenIcon } from "@/components/common/token-icon";
import { WeightCompare } from "@/components/common/weight-compare";
import { formatDecimal, formatPct, formatUsd, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import type { StrategyPerformance } from "@/lib/types";
import { cn } from "@/lib/utils";

type Holding = StrategyPerformance["holdings"][number];

function Drift({ holding }: { holding: Holding }) {
  const t = useT();
  // Taken out of the basket: it is not out of balance, it is simply no longer bought.
  if (!holding.inBasket) return <span className="text-muted-foreground">{t("analytics.noNewBuys")}</span>;
  if (holding.weightBps === null || holding.targetWeightBps === null) return <span className="text-muted-foreground">{"—"}</span>;
  const pp = (holding.weightBps - holding.targetWeightBps) / 100;
  return (
    <span className={cn("tabular-nums", Math.abs(pp) >= 5 ? "text-warning" : "text-muted-foreground")}>
      {pp > 0 ? "+" : pp < 0 ? "−" : ""}
      {t("analytics.points", { value: formatDecimal(Math.abs(pp), 1) })}
    </span>
  );
}

/**
 * What this strategy holds against the basket's targets. Filled bar = holding, tick = target. A token that was taken out of
 * the basket keeps its row (grey bar, "Removed" badge, target 0%) for as long as it was bought.
 */
export function HoldingsList({ row }: { row: StrategyPerformance }) {
  const t = useT();
  if (row.holdings.length === 0) return <p className="text-sm text-muted-foreground">{t("analytics.noHoldings")}</p>;
  return (
    <ul className="flex flex-col divide-y">
      {[...row.holdings]
        .sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0))
        .map((h) => (
          <li
            key={h.token}
            data-removed={h.inBasket ? undefined : "true"}
            className="grid items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0 sm:grid-cols-[8rem_1fr_6rem]"
          >
            <div className="flex min-w-0 flex-col">
              <span className="flex items-center gap-2 font-medium">
                <TokenIcon chain={row.chain} asset={h.token} symbol={h.symbol} size="sm" className={cn(!h.inBasket && "opacity-70")} />
                {h.symbol ?? <span className="font-mono text-xs">{shortMiddle(h.token)}</span>}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                <TokenAmount chain={row.chain} asset={h.token} amount={h.acquired} icon={false} />
              </span>
            </div>
            <div className="flex flex-col gap-1">
              <WeightCompare targetBps={h.targetWeightBps} currentBps={h.weightBps} muted={!h.inBasket} />
              <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground tabular-nums">
                {!h.inBasket && <Badge variant="neutral">{t("analytics.removed")}</Badge>}
                {t("analytics.holdingOf", {
                  weight: h.weightBps === null ? "—" : formatPct(h.weightBps / 100, { digits: 1 }),
                  target: h.targetWeightBps === null ? t("analytics.noTarget") : formatPct(h.targetWeightBps / 100, { digits: 1 }),
                })}{" "}
                &middot; <Drift holding={h} />
              </p>
            </div>
            <div className="flex flex-col sm:items-end">
              <span className="text-sm font-medium tabular-nums">{formatUsd(h.valueUsd)}</span>
              <span className="text-xs text-muted-foreground tabular-nums">{t("analytics.paid", { amount: formatUsd(h.investedUsd) })}</span>
            </div>
          </li>
        ))}
    </ul>
  );
}
