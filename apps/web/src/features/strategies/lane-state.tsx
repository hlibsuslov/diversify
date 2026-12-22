import { CHAINS, formatUnits, type Basket, type ChainKey, type LaneWait, type Strategy, type StrategyLane, type TopUp } from "@diversify/shared";
import { CircleAlertIcon } from "lucide-react";
import { Fragment } from "react";
import { ChainIcon } from "@/components/common/chain-icon";
import { CopyTextButton } from "@/components/common/copy-button";
import { Progress } from "@/components/ui/progress";
import { chainShortName } from "@/features/wallets/chain-names";
import { useSettings } from "@/hooks/use-settings";
import { useWalletGas } from "@/hooks/use-wallets";
import { formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { FeeChoices } from "./fee-choices";
import { laneMoveGate } from "./lane-gate";
import { LaneTransit } from "./lane-transit";
import { owedKind, tokensPerChain } from "./lane-model";
import { feeNeed } from "./network-fees";
import { potProgress } from "./overview-model";
import { draftFromStrategy } from "./strategy-draft";
import { laneTarget } from "./strategy-state";
import { Heading } from "./strategy-ui";
import { TopUpLine } from "./top-up-line";
import { waitText } from "./wait-text";

/** Whether owed money may move at all, as the switches stand. Until the settings are read, only the strategy's own switch says no. */
export function useMovesOn(strategy: Strategy): boolean {
  const settings = useSettings();
  if (!settings.data) return strategy.laneTransfers !== false;
  const gate = laneMoveGate(settings.data, strategy.lifecycle === "active", strategy.laneTransfers !== false);
  return gate === "live" || gate === "paper";
}

/** One sum waiting to move to a chain; `showSource` adds where it sits (a chain owed from several places, each moving on its own). */
export function OwedLine({ wait, chain, showSource, movesOn }: { wait: LaneWait; chain: ChainKey; showSource: boolean; movesOn: boolean }) {
  const t = useT();
  const kind = owedKind(wait, movesOn);
  const have = formatUsd(wait.usd);
  // The engine's record says why; a server that sends none leaves the panel its own reading of the two sums.
  const said = waitText(t, wait.wait, { of: "owed", chain });
  return (
    <p className="text-xs text-muted-foreground tabular-nums">
      {said
        ? said.saysAmount
          ? said.text
          : `${t("strategies.lanes.waiting", { have })} · ${said.text}`
        : kind === "below"
          ? t("strategies.lanes.waitingBelow", { have, need: formatUsd(wait.minTransferUsd) })
          : kind === "never"
            ? t("strategies.lanes.never", { have })
            : kind === "off"
              ? t("strategies.lanes.waitingOff", { have })
              : [t("strategies.lanes.waiting", { have }), serverText(wait.reason)].filter(Boolean).join(" · ")}
      {showSource && <> · {t("strategies.lanes.from", { coin: wait.from.coin, chain: chainShortName(wait.from.chain) })}</>}
    </p>
  );
}

/**
 * A chain short of the coin its fees are paid in, said on its own row: how much to add and where. Nothing while the balance is
 * unread or the read failed, since then nothing is known about it. A pot that needs a deposit says so here too: not while the chain has
 * no fee coin at all, since that deposit would buy nothing, and with one address button for both.
 */
function LaneNeeds({ lane, tokens, forwarding, topUp }: { lane: StrategyLane; tokens: number; forwarding: boolean; topUp: TopUp | null }) {
  const t = useT();
  const gas = useWalletGas(lane.walletId);
  if (!gas.data) return topUp && <TopUpLine topUp={topUp} />;
  const { have, short } = feeNeed(lane.chain, gas.data, tokens, forwarding);
  if (short === 0n) return topUp && <TopUpLine topUp={topUp} />;
  const { nativeSymbol: symbol, nativeDecimals } = CHAINS[lane.chain as ChainKey];
  const amount = formatUnits(short, nativeDecimals, 4);
  return (
    <>
      {topUp && have > 0n && <TopUpLine topUp={topUp} copy={false} />}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <p className="flex min-w-0 flex-1 basis-48 items-start gap-1.5 text-xs font-medium">
          <CircleAlertIcon className="mt-px size-3.5 shrink-0 text-warning" aria-hidden="true" />
          {t(have === 0n ? "strategies.lanes.gas" : "strategies.lanes.gasLow", { symbol, amount })}
        </p>
        <CopyTextButton value={lane.address} size="default" variant="outline">
          {t("explorer.copyAddress")}
        </CopyTextButton>
      </div>
    </>
  );
}

/**
 * A strategy with lanes, chain by chain: what each chain's pot holds against what it must reach (a chain buys on its own, so
 * the sum of the pots fills nothing), and what waits to move there. Nothing for a single-chain strategy.
 */
export function LaneState({ strategy, basket }: { strategy: Strategy; basket: Basket | undefined }) {
  const t = useT();
  const movesOn = useMovesOn(strategy);
  const lanes = strategy.state.lanes;
  if (lanes.length === 0) return null;
  const target = laneTarget(strategy);
  const tokens = tokensPerChain(basket ? [basket] : []);
  const draft = draftFromStrategy(strategy);
  const forwarding = draft.destMode === "forward" && draft.delivery !== "direct_or_defer";
  return (
    <section aria-label={t("strategies.lanes.title")} className="flex min-w-0 flex-col gap-2">
      <Heading>{t("strategies.lanes.title")}</Heading>
      <ul className="flex flex-col divide-y divide-border/70 text-sm">
        {lanes.map((lane) => {
          const name = chainShortName(lane.chain);
          const pot = lane.potUsd ?? 0;
          const progress = potProgress(pot, target);
          const wallet = strategy.lanes.find((l) => l.chain === lane.chain);
          // Too small to buy is what the row and its bar already show.
          const held = lane.potWait?.code === "size" && target !== null ? null : waitText(t, lane.potWait, { of: "pot", chain: lane.chain });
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
              {held && <p className="text-xs text-muted-foreground tabular-nums">{held.text}</p>}
              <LaneTransit
                strategyId={strategy.id}
                chain={lane.chain}
                owed={lane.owed.length > 0}
                plain={(lane.inTransitUsd ?? 0) > 0 ? t("strategies.lanes.inTransit", { usd: formatUsd(lane.inTransitUsd) }) : null}
              />
              {(lane.cashUsd ?? 0) > 0 && (
                <p className="text-xs text-muted-foreground tabular-nums">{t("strategies.lanes.cash", { usd: formatUsd(lane.cashUsd) })}</p>
              )}
              {wallet && <LaneNeeds lane={wallet} tokens={tokens.get(lane.chain) ?? 0} forwarding={forwarding} topUp={lane.topUp ?? null} />}
              {lane.owed.map((wait) => (
                <Fragment key={`${wait.from.chain}:${wait.from.coin}`}>
                  <OwedLine wait={wait} chain={lane.chain} showSource={lane.owed.length > 1} movesOn={movesOn} />
                  {movesOn && <FeeChoices strategy={strategy} chain={lane.chain} wait={wait} />}
                </Fragment>
              ))}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
