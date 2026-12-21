import type { ReactNode } from "react";
import type { Placement, PlacementOption } from "@diversify/shared";
import { useLiquidity, type LiquidityView } from "@/hooks/use-liquidity";
import { chainShortName } from "@/features/wallets/chain-names";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ChainIcon } from "./chain-icon";
import { costText, legendText, noteText, optionWho, sameToken, splitOptions, stateText, type TokenRef } from "./chain-comparison-model";
import { LiquidityChip } from "./liquidity-chip";

/**
 * One asset on every chain and issuer, a line each: what this buy costs in total, its liquidity (comfortable up to), and the
 * state with its one reason; the engine's choice first. `current`: the token in hand; `action`: a control at the end of a line;
 * `moving`: whether the cost counts moving the money (the caller said where it lands).
 */
export function ChainComparison({
  placement,
  current,
  moving,
  action,
}: {
  placement: Placement;
  current?: TokenRef;
  moving: boolean;
  action?: (o: PlacementOption) => ReactNode;
}) {
  const t = useT();
  const { shown, folded } = splitOptions(placement.options, current);
  const best = placement.options.find((o) => o.state === "best");
  // One look at every option at this buy's size: looking queues what isn't measured, and the ranking is read again once it is.
  const liquidity = useLiquidity(placement.options.map((o) => ({ chain: o.chain, address: o.address, buyUsd: placement.buyUsd })));
  const line = (o: PlacementOption) => (
    <Line
      key={`${o.chain}:${o.address}`}
      option={o}
      best={best}
      current={sameToken(o, current)}
      liquidity={liquidity.profileOf(o.chain, o.address)}
      loading={liquidity.loading}
      action={action?.(o)}
    />
  );
  return (
    <div className="@container flex min-w-0 flex-col gap-2" data-testid="chain-comparison">
      <ul className="flex flex-col divide-y divide-border/70">{shown.map(line)}</ul>
      {folded.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground select-none">{t.plural("compare.folded", folded.length)}</summary>
          <ul className="mt-1 flex flex-col divide-y divide-border/70">{folded.map(line)}</ul>
        </details>
      )}
      <p className="text-xs text-muted-foreground">{legendText(placement, moving, t)}</p>
    </div>
  );
}

function Line({
  option: o,
  best,
  current,
  liquidity,
  loading,
  action,
}: {
  option: PlacementOption;
  best: PlacementOption | undefined;
  current: boolean;
  liquidity: LiquidityView | undefined;
  loading: boolean;
  action?: ReactNode;
}) {
  const t = useT();
  const note = noteText(o, t);
  const state = [stateText(o, best, t), current ? t("compare.current") : null].filter(Boolean).join(" · ");
  return (
    <li data-state={o.state} className="flex min-w-0 items-center gap-3 py-2 text-xs">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 @lg:grid @lg:grid-cols-[minmax(0,1.1fr)_3.5rem_9.5rem_minmax(0,1fr)]">
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
          <ChainIcon chain={o.chain} size={14} />
          <span className="shrink-0 font-medium">{chainShortName(o.chain)}</span>
          <span className="truncate text-muted-foreground" title={o.symbol}>
            {optionWho(o)}
          </span>
        </span>
        <span className={cn("text-right text-sm tabular-nums", o.eligible === true ? "font-medium" : "text-muted-foreground")}>
          {costText(o.costPct.total)}
        </span>
        {/* A second line where the container is narrow; two more columns where it is wide. */}
        <span className="flex min-w-0 basis-full items-center justify-between gap-3 @lg:contents">
          <span className="flex min-w-0">
            <LiquidityChip profile={liquidity} loading={loading} />
          </span>
          <span className={cn("@max-lg:text-right", o.state === "best" ? "font-medium text-success" : "text-muted-foreground")}>{state}</span>
        </span>
        {note && <span className="col-span-full basis-full text-muted-foreground">{note}</span>}
      </div>
      {action}
    </li>
  );
}
