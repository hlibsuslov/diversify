import type { LaneWait, Strategy } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { Progress } from "@/components/ui/progress";
import { chainShortName } from "@/features/wallets/chain-names";
import { useSettings } from "@/hooks/use-settings";
import { formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { laneMoveGate } from "./lane-gate";
import { owedKind } from "./lane-model";
import { potProgress } from "./overview-model";
import { laneTarget } from "./strategy-state";
import { Heading } from "./strategy-ui";

/** Whether owed money may move at all, as the switches stand. Until the settings are read, only the strategy's own switch says no. */
export function useMovesOn(strategy: Strategy): boolean {
  const settings = useSettings();
  if (!settings.data) return strategy.laneTransfers !== false;
  const gate = laneMoveGate(settings.data, strategy.lifecycle === "active", strategy.laneTransfers !== false);
  return gate === "live" || gate === "paper";
}

/** One sum waiting to move to a chain; `showSource` adds where it sits (a chain owed from several places, each moving on its own). */
export function OwedLine({ wait, showSource, movesOn }: { wait: LaneWait; showSource: boolean; movesOn: boolean }) {
  const t = useT();
  const kind = owedKind(wait, movesOn);
  const have = formatUsd(wait.usd);
  return (
    <p className="text-xs text-muted-foreground tabular-nums">
      {kind === "below"
        ? t("strategies.lanes.waitingBelow", { have, need: formatUsd(wait.minTransferUsd) })
        : kind === "never"
          ? t("strategies.lanes.never", { have })
          : kind === "off"
            ? t("strategies.lanes.waitingOff", { have })
            : [t("strategies.lanes.waiting", { have }), wait.reason].filter(Boolean).join(" · ")}
      {showSource && <> · {t("strategies.lanes.from", { coin: wait.from.coin, chain: chainShortName(wait.from.chain) })}</>}
    </p>
  );
}

/**
 * A strategy with lanes, chain by chain: what each chain's pot holds against what it must reach (a chain buys on its own, so
 * the sum of the pots fills nothing), and what waits to move there. Nothing for a single-chain strategy.
 */
export function LaneState({ strategy }: { strategy: Strategy }) {
  const t = useT();
  const movesOn = useMovesOn(strategy);
  const lanes = strategy.state.lanes;
  if (lanes.length === 0) return null;
  const target = laneTarget(strategy);
  return (
    <section aria-label={t("strategies.lanes.title")} className="flex min-w-0 flex-col gap-2">
      <Heading>{t("strategies.lanes.title")}</Heading>
      <ul className="flex flex-col divide-y divide-border/70 text-sm">
        {lanes.map((lane) => {
          const name = chainShortName(lane.chain);
          const pot = lane.potUsd ?? 0;
          const progress = potProgress(pot, target);
          return (
            <li key={lane.chain} className="flex min-w-0 flex-col gap-1 py-2 first:pt-0 last:pb-0">
              <div className="flex min-w-0 items-center justify-between gap-3">
                <span className="inline-flex min-w-0 items-center gap-2 font-medium">
                  <ChainIcon chain={lane.chain} size={16} />
                  <span className="truncate">{name}</span>
                </span>
                <span className="shrink-0 tabular-nums">
                  <span className="font-medium">{formatUsd(lane.potUsd)}</span>
                  {target !== null && <span className="text-muted-foreground"> {t("strategies.status.ofTarget", { target: formatUsd(target) })}</span>}
                </span>
              </div>
              {progress && target !== null && (
                <Progress
                  value={progress.pct}
                  className="h-1.5"
                  aria-label={`${name}: ${t("strategies.status.potProgress", { pot: formatUsd(pot), target: formatUsd(target) })}`}
                />
              )}
              {(lane.inTransitUsd ?? 0) > 0 && (
                <p className="text-xs text-muted-foreground tabular-nums">{t("strategies.lanes.inTransit", { usd: formatUsd(lane.inTransitUsd) })}</p>
              )}
              {(lane.cashUsd ?? 0) > 0 && (
                <p className="text-xs text-muted-foreground tabular-nums">{t("strategies.lanes.cash", { usd: formatUsd(lane.cashUsd) })}</p>
              )}
              {lane.owed.map((wait) => (
                <OwedLine key={`${wait.from.chain}:${wait.from.coin}`} wait={wait} showSource={lane.owed.length > 1} movesOn={movesOn} />
              ))}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
