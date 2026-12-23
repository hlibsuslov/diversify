import { BY_HAND, type Portfolio } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { ErrorState } from "@/components/common/states";
import { Skeleton } from "@/components/ui/skeleton";
import { usePortfolioAsset, type PortfolioScope } from "@/hooks/use-portfolio";
import { chainName } from "@/lib/chains";
import { formatDay, formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { PriceChart } from "./portfolio-chart";
import { type AssetRow, pricePoints, signedUsd, toneOf } from "./portfolio-model";

/** One asset: its price against what was paid, and which strategy holds how much of it, and where. */
export function AssetDetail({ row, portfolio, scope }: { row: AssetRow; portfolio: Portfolio; scope: PortfolioScope }) {
  const t = useT();
  const { asset, positions } = row;
  const cash = asset.kind === "cash";
  const names = new Map(portfolio.strategies.map((s) => [s.id, s.name]));
  const symbols = new Map(asset.tokens.map((x) => [`${x.chain}:${x.address}`, x.symbol]));
  const first = positions.reduce((min, p) => (p.firstBuyAt < min ? p.firstBuyAt : min), positions[0]?.firstBuyAt ?? "");
  return (
    <div className={cn("grid gap-6", !cash && "lg:grid-cols-[minmax(0,1fr)_17rem]")}>
      {!cash && <AssetPrice row={row} scope={scope} />}
      <div className="flex min-w-0 flex-col gap-3">
        <ul className="flex flex-col divide-y divide-border/70">
          {positions.map((p) => (
            <li key={`${p.strategyId ?? BY_HAND}:${p.chain}:${p.address}`} className="flex items-center justify-between gap-4 py-2.5 text-sm first:pt-0">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate font-medium">
                  {p.strategyId === null ? t("portfolio.byHand") : (names.get(p.strategyId) ?? t("portfolio.removedStrategy"))}
                </span>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <ChainIcon chain={p.chain} size={12} />
                  {cash ? chainName(p.chain) : `${symbols.get(`${p.chain}:${p.address}`) ?? asset.symbol} · ${chainName(p.chain)}`}
                </span>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-0.5 tabular-nums">
                <span className="font-medium">{formatUsd(p.valueUsd)}</span>
                {!cash && <span className={cn("text-xs", toneOf(pnlOf(p)))}>{signedUsd(pnlOf(p))}</span>}
              </div>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          {t.plural("portfolio.buysSince", row.buys, { day: formatDay(first) })}
          {Math.abs(row.realizedUsd) >= 0.005 && ` · ${t("portfolio.realized", { amount: signedUsd(row.realizedUsd) })}`}
        </p>
      </div>
    </div>
  );
}

const pnlOf = (p: AssetRow["positions"][number]) => p.valueUsd - p.costUsd + p.realizedUsd;

function AssetPrice({ row, scope }: { row: AssetRow; scope: PortfolioScope }) {
  const t = useT();
  const q = usePortfolioAsset(row.asset.id, scope);
  if (q.isPending) return <Skeleton className="h-56" role="status" aria-label={t("common.loading")} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <PriceChart
      points={pricePoints(q.data)}
      label={t("portfolio.priceChart", { symbol: row.asset.symbol })}
      note={row.asset.estimated && <span className="text-xs text-muted-foreground">{t("portfolio.estimatedOne")}</span>}
    />
  );
}
