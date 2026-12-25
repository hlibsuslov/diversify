import type { ReactNode } from "react";
import type { Placement, PlacementOption } from "@diversify/shared";
import { liquidityKey, useLiquidity, type LiquidityView } from "@/hooks/use-liquidity";
import { chainShortName } from "@/features/wallets/chain-names";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ChainIcon } from "./chain-icon";
import {
  costText,
  costUsdText,
  costWithPct,
  legendText,
  noteText,
  optionWho,
  sameToken,
  splitOptions,
  stateText,
  type TokenRef,
} from "./chain-comparison-model";
import { LiquidityChip } from "./liquidity-chip";
import { RetryLine } from "./states";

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
  // Every option's profile at this buy's size, only read: the placement queued the ones that can still pass, and is asked again once
  // they are measured.
  const liquidity = useLiquidity(
    placement.options.map((o) => ({ chain: o.chain, address: o.address, buyUsd: placement.buyUsd })),
    placement.options.filter((o) => o.queued).map((o) => liquidityKey(o.chain, o.address)),
  );
  const line = (o: PlacementOption) => (
    <Line
      key={`${o.chain}:${o.address}`}
      option={o}
      best={best}
      buyUsd={placement.buyUsd}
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
      {liquidity.failed && <RetryLine text={t("liquidity.failedList")} onRetry={liquidity.retry} />}
      <p className="text-xs text-muted-foreground">{legendText(placement, moving, t)}</p>
    </div>
  );
}

function Line({
  option: o,
  best,
  buyUsd,
  current,
  liquidity,
  loading,
  action,
}: {
  option: PlacementOption;
  best: PlacementOption | undefined;
  buyUsd: number;
  current: boolean;
  liquidity: LiquidityView | undefined;
  loading: boolean;
  action?: ReactNode;
}) {
  const t = useT();
  const note = noteText(o, t);
  const state = [stateText(o, best, t, buyUsd), current ? t("compare.current") : null].filter(Boolean).join(" · ");
  return (
    <li data-state={o.state} className="flex min-w-0 items-center gap-3 py-2 text-xs">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 @lg:grid @lg:grid-cols-[minmax(0,1.2fr)_3.5rem_9.5rem_minmax(0,1fr)] @lg:gap-x-2">
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
          <ChainIcon chain={o.chain} size={14} />
          <span className="shrink-0 font-medium">{chainShortName(o.chain)}</span>
          <span className="truncate text-muted-foreground" title={o.symbol}>
            {optionWho(o)}
          </span>
        </span>
        <span className={cn("text-right text-sm tabular-nums", o.eligible === true ? "font-medium" : "text-muted-foreground")}>
          <span aria-hidden="true" className="block">
            {costUsdText(o.costPct.total, buyUsd)}
          </span>
          {o.costPct.total !== null && (
            <span aria-hidden="true" className="block text-xs font-normal text-muted-foreground">
              {costText(o.costPct.total)}
            </span>
          )}
          <span className="sr-only">
            {o.costPct.total === null ? t("compare.costUnknown") : t("compare.cost", { cost: costWithPct(o.costPct.total, buyUsd) })}
          </span>
        </span>
        {/* A second line where the container is narrow (the chip whole, the state beside or under it); two more columns where it is wide. */}
        <span className="flex min-w-0 basis-full flex-wrap items-center gap-x-3 gap-y-1 @lg:contents">
          <span className="flex max-w-full min-w-0 shrink-0">
            <LiquidityChip profile={liquidity} loading={loading} />
          </span>
          <span className={cn("@max-lg:min-w-28 @max-lg:flex-1 @max-lg:text-right", o.state === "best" ? "font-medium text-success" : "text-muted-foreground")}>
            {state}
          </span>
        </span>
        {note && <span className="col-span-full basis-full text-muted-foreground">{note}</span>}
      </div>
      {action}
    </li>
  );
}
