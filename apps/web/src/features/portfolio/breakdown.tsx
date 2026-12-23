import { useState, type ReactNode } from "react";
import { BY_HAND, type ChainKey, type Portfolio, type PortfolioKind, rollupBy } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { SectionHead, Surface } from "@/components/common/section";
import { TokenIcon } from "@/components/common/token-icon";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { chainName } from "@/lib/chains";
import { formatPct, formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { type AssetRow, movers, signedUsd, toneOf } from "./portfolio-model";

const VIEWS = ["strategy", "kind", "chain"] as const;
type View = (typeof VIEWS)[number];

/** Where the money is: the same positions split by strategy, by kind of asset, or by the chain the engine bought on. */
export function Breakdown({ portfolio, onStrategy }: { portfolio: Portfolio; onStrategy: (id: string) => void }) {
  const t = useT();
  const [picked, setView] = useState<View>("strategy");
  // One strategy alone is not a split.
  const several = new Set(portfolio.positions.map((p) => p.strategyId)).size > 1;
  const views = several ? VIEWS : VIEWS.filter((v) => v !== "strategy");
  const view = several || picked !== "strategy" ? picked : "kind";
  const kinds = new Map(portfolio.assets.map((a) => [a.id, a.kind]));
  const names = new Map(portfolio.strategies.map((s) => [s.id, s.name]));
  const groups = rollupBy(portfolio.positions, (p): string =>
    view === "strategy" ? (p.strategyId ?? BY_HAND) : view === "chain" ? p.chain : (kinds.get(p.assetId) ?? "crypto"),
  );
  const nameOf = (key: string): ReactNode => {
    if (view === "kind") return t(`portfolio.kinds.${key as PortfolioKind}`);
    if (view === "chain")
      return (
        <span className="flex min-w-0 items-center gap-2">
          <ChainIcon chain={key as ChainKey} size={16} />
          <span className="truncate">{chainName(key as ChainKey)}</span>
        </span>
      );
    const name = key === BY_HAND ? t("portfolio.byHand") : (names.get(key) ?? t("portfolio.removedStrategy"));
    return (
      <button
        type="button"
        onClick={() => onStrategy(key)}
        title={name}
        className="block max-w-full truncate rounded-sm text-left underline-offset-4 outline-none hover:underline focus-visible:underline"
      >
        {name}
      </button>
    );
  };

  return (
    <section aria-labelledby="portfolio-split" className="flex min-w-0 flex-col gap-4">
      <SectionHead id="portfolio-split" title={t("portfolio.split.title")} />
      <Surface className="flex flex-col gap-5 p-5">
        <SegmentedControl size="sm" value={view} onValueChange={(v) => setView(v as View)} aria-label={t("portfolio.split.label")} className="w-full">
          {views.map((v) => (
            <SegmentedControlItem key={v} value={v}>
              {t(`portfolio.split.${v}`)}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <ul className="flex flex-col gap-4">
          {groups.map((g) => (
            <li key={g.key} className="flex flex-col gap-1.5 text-sm">
              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 font-medium">{nameOf(g.key)}</span>
                <span className="shrink-0 font-medium tabular-nums">{formatUsd(g.valueUsd)}</span>
              </div>
              <span className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                <span className="block h-full rounded-full bg-chart-1" style={{ width: `${Math.max(1, g.share)}%` }} />
              </span>
              <div className="flex justify-between gap-3 text-xs text-muted-foreground tabular-nums">
                <span>{formatPct(g.share, { digits: g.share < 10 ? 1 : 0 })}</span>
                <span className={toneOf(g.pnlUsd)}>
                  {signedUsd(g.pnlUsd)} ({formatPct(g.pnlPct, { sign: true, digits: 1 })})
                </span>
              </div>
            </li>
          ))}
        </ul>
      </Surface>
    </section>
  );
}

/** Which assets made the result: gains to the right of the middle line, losses to the left, on one scale. */
export function Movers({ rows }: { rows: AssetRow[] }) {
  const t = useT();
  const shown = movers(rows);
  if (shown.length < 2) return null;
  const max = Math.max(...shown.map((r) => Math.abs(r.pnlUsd)));
  return (
    <section aria-labelledby="portfolio-movers" className="flex min-w-0 flex-col gap-4">
      <SectionHead id="portfolio-movers" title={t("portfolio.movers")} />
      <Surface className="p-5">
        <ul className="flex flex-col gap-3">
          {shown.map((r) => {
            const first = r.asset.tokens[0];
            const up = r.pnlUsd > 0;
            return (
              <li key={r.asset.id} className="grid grid-cols-[1.25rem_4.5rem_minmax(0,1fr)_4.5rem] items-center gap-2.5 text-sm">
                {first && <TokenIcon chain={first.chain} asset={first.address} symbol={r.asset.symbol} size="sm" />}
                <span className="truncate font-medium">{r.asset.symbol}</span>
                <span className="relative h-2" aria-hidden="true">
                  <span className="absolute inset-y-[-3px] left-1/2 w-px bg-border" />
                  <span
                    className={cn("absolute inset-y-0", up ? "left-1/2 rounded-r-full bg-success" : "right-1/2 rounded-l-full bg-danger")}
                    style={{ width: `${Math.max(1.5, (Math.abs(r.pnlUsd) / max) * 50)}%` }}
                  />
                </span>
                <span className={cn("text-right tabular-nums", toneOf(r.pnlUsd))}>{signedUsd(r.pnlUsd)}</span>
              </li>
            );
          })}
        </ul>
      </Surface>
    </section>
  );
}
