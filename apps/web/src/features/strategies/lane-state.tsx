import type { ChainKey, LaneWait, Strategy } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { owedStatus } from "./lane-model";
import { Heading } from "./strategy-ui";

/** One amount owed to a lane, with what it waits for; `showSource` adds where it comes from (a lane owed from several places). */
export function OwedLine({ wait, chain, showSource }: { wait: LaneWait; chain: ChainKey; showSource: boolean }) {
  const t = useT();
  const status = owedStatus(wait);
  return (
    <p className="text-xs text-muted-foreground tabular-nums">
      <span className="text-foreground">{t("strategies.lanes.owed", { chain: chainShortName(chain), usd: formatUsd(wait.usd) })}</span>
      {" · "}
      {status === "never"
        ? t("strategies.lanes.never")
        : status === "ready"
          ? // Within the fee limit, but it moves when the lane needs it (its next buy, its minimum batch) and transfers are on: the reason says which.
            serverText(wait.reason) || t("strategies.lanes.ready")
          : t("strategies.lanes.waits", { min: formatUsd(wait.minTransferUsd) })}
      {showSource && <> · {t("strategies.lanes.from", { coin: wait.from.coin, chain: chainShortName(wait.from.chain) })}</>}
    </p>
  );
}

/**
 * A strategy with lanes, chain by chain: what each lane holds to buy with, and what is owed to it from deposits that landed on
 * another chain, with what it waits for. Nothing for a single-chain strategy.
 */
export function LaneState({ strategy }: { strategy: Strategy }) {
  const t = useT();
  const lanes = strategy.state.lanes;
  if (lanes.length === 0) return null;
  return (
    <section aria-label={t("strategies.lanes.title")} className="flex min-w-0 flex-col gap-2">
      <Heading>{t("strategies.lanes.title")}</Heading>
      <ul className="flex flex-col divide-y divide-border/70 text-sm">
        {lanes.map((lane) => {
          const name = chainShortName(lane.chain);
          return (
            <li key={lane.chain} className="flex min-w-0 flex-col gap-1 py-2 first:pt-0 last:pb-0">
              <div className="flex min-w-0 items-center justify-between gap-3">
                <span className="inline-flex min-w-0 items-center gap-2 font-medium">
                  <ChainIcon chain={lane.chain} size={16} />
                  <span className="truncate">{name}</span>
                </span>
                <span className="font-medium tabular-nums">{formatUsd(lane.potUsd)}</span>
              </div>
              {(lane.inTransitUsd ?? 0) > 0 && (
                <p className="text-xs text-muted-foreground tabular-nums">{t("strategies.lanes.inTransit", { usd: formatUsd(lane.inTransitUsd) })}</p>
              )}
              {(lane.cashUsd ?? 0) > 0 && (
                <p className="text-xs text-muted-foreground tabular-nums">{t("strategies.lanes.cash", { usd: formatUsd(lane.cashUsd) })}</p>
              )}
              {lane.owed.map((wait) => (
                <OwedLine key={`${wait.from.chain}:${wait.from.coin}`} wait={wait} chain={lane.chain} showSource={lane.owed.length > 1} />
              ))}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
