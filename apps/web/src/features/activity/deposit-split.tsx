import { Link } from "react-router";
import type { ChainKey, DepositAllocation, Strategy } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { feeBlock } from "@/features/strategies/fee-block";
import { FeeChoices } from "@/features/strategies/fee-choices";
import { owedKind } from "@/features/strategies/lane-model";
import { useMovesOn } from "@/features/strategies/lane-state";
import { waitText } from "@/features/strategies/wait-text";
import { chainShortName } from "@/features/wallets/chain-names";
import { useDepositSplit } from "@/hooks/use-activity";
import { useStrategies } from "@/hooks/use-strategies";
import { formatDateTime, formatFeeUsd, formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { gistOf, splitLines, waitingFor, type SplitLine } from "./split-model";

/** How far a waiting share is from moving: all of what waits with it, against the smallest transfer. */
function WaitingProgress({ strategy, from, line }: { strategy: Strategy; from: ChainKey; line: SplitLine }) {
  const t = useT();
  const movesOn = useMovesOn(strategy);
  const chain = line.chains[0]!;
  const found = waitingFor(strategy, from, chain, line.usd);
  const own = waitText(t, line.wait, { of: "owed", chain });
  if (!found) return (own?.text ?? serverText(line.reason)) ? <p>{own?.text ?? serverText(line.reason)}</p> : null;
  const { wait, moreDeposits } = found;
  const kind = owedKind(wait, movesOn);
  const have = formatUsd(wait.usd);
  // Everything owed waits together, so its record speaks over the part's own.
  const said = waitText(t, wait.wait, { of: "owed", chain });
  if (feeBlock(wait.wait) && movesOn)
    return (
      <>
        <p>{said?.text}</p>
        {moreDeposits !== null && <p>{t.plural("activity.split.moreDeposits", moreDeposits)}</p>}
        <FeeChoices strategy={strategy} chain={chain} wait={wait} />
      </>
    );
  if (said && !(wait.wait?.code === "size" && kind === "below"))
    return <p>{said.saysAmount ? said.text : `${t("strategies.lanes.waiting", { have })} · ${said.text}`}</p>;
  if (kind === "off") return <p>{t("strategies.lanes.waitingOff", { have })}</p>;
  if (kind === "never") return <p>{t("strategies.lanes.never", { have })}</p>;
  if (kind === "waiting") return <p>{serverText(line.reason) ?? t("strategies.lanes.waiting", { have })}</p>;
  const text = t("strategies.lanes.waitingBelow", { have, need: formatUsd(wait.minTransferUsd) });
  return (
    <>
      <p>{text}</p>
      <Progress value={(100 * wait.usd) / wait.minTransferUsd!} className="my-1 h-1.5 max-w-56" aria-label={`${chainShortName(chain)}: ${text}`} />
      {moreDeposits !== null && <p>{t.plural("activity.split.moreDeposits", moreDeposits)}</p>}
    </>
  );
}

function Line({ line, from, strategy, min }: { line: SplitLine; from: ChainKey; strategy: Strategy | undefined; min: number | null }) {
  const t = useT();
  const chain = line.chains.length === 1 ? line.chains[0]! : null;
  const waits = line.status === "held" || line.status === "refunded";
  const title =
    line.status === "ignored"
      ? min !== null
        ? t("activity.split.ignored", { min: formatUsd(min) })
        : t("activity.split.ignoredNoMin")
      : line.status === "held"
        ? t("activity.split.held", { chain: chainShortName(line.chains[0]!) })
        : t(`activity.split.${line.status}`);
  return (
    <li className="flex min-w-0 flex-col gap-0.5">
      <p className="flex min-w-0 items-baseline justify-between gap-3">
        <span className="min-w-0 wrap-anywhere">{title}</span>
        <span className="shrink-0 tabular-nums">{formatFeeUsd(line.usd)}</span>
      </p>
      <div className="text-xs text-muted-foreground tabular-nums">
        <p className="flex min-w-0 flex-wrap items-center gap-x-1.5">
          {chain && <ChainIcon chain={chain} size={12} />}
          <span>{line.chains.map(chainShortName).join(", ")}</span>
          {line.nextAt && <span>· {t("activity.split.nextAt", { at: formatDateTime(line.nextAt) })}</span>}
        </p>
        {!waits && !line.nextAt && serverText(line.reason) && (
          <p>{waitText(t, line.wait, { of: "pot", chain: line.chains[0]! })?.text ?? serverText(line.reason)}</p>
        )}
        {waits && (strategy ? <WaitingProgress strategy={strategy} from={from} line={line} /> : serverText(line.reason) && <p>{serverText(line.reason)}</p>)}
      </div>
    </li>
  );
}

function Allocation({ a, many, fold, from, strategy }: { a: DepositAllocation; many: boolean; fold: boolean; from: ChainKey; strategy: Strategy | undefined }) {
  const t = useT();
  const lines = splitLines(a.parts);
  const name = many && (
    <span className="flex min-w-0 items-baseline justify-between gap-3">
      <span className="truncate font-medium text-foreground">{a.name}</span>
      <span className="tabular-nums text-foreground">{formatFeeUsd(a.usd)}</span>
    </span>
  );
  const body = (
    <ul className="flex flex-col gap-2">
      {lines.map((line) => (
        <Line key={`${line.status}:${line.chains[0]}`} line={line} from={from} strategy={strategy} min={a.minDepositUsd} />
      ))}
    </ul>
  );
  return (
    <li className="flex min-w-0 flex-col gap-1.5" data-testid={`split-${a.strategyId}`}>
      {a.state === "paused" ? (
        <>
          {name}
          <p className="text-xs text-muted-foreground">
            {!many && <span className="font-medium text-foreground">{a.name} · </span>}
            {a.pickup ? t("activity.split.paused") : t("activity.split.pausedLost")}
          </p>
        </>
      ) : lines.length === 1 && lines[0]!.status === "ignored" ? (
        // Dust is set aside whole: one line, not one per chain.
        <>
          {name}
          <p className="flex min-w-0 items-baseline justify-between gap-3 text-muted-foreground">
            <span>{a.minDepositUsd !== null ? t("activity.split.ignored", { min: formatUsd(a.minDepositUsd) }) : t("activity.split.ignoredNoMin")}</span>
            {!many && <span className="tabular-nums">{formatFeeUsd(a.usd)}</span>}
          </p>
        </>
      ) : fold ? (
        <ExpandableDetails
          summary={
            <>
              {name}
              <span className="block text-xs">
                {gistOf(a.parts)
                  .map((g) => t(`activity.split.gist.${g.kind}`, { usd: formatFeeUsd(g.usd) }))
                  .join(" · ")}
              </span>
            </>
          }
        >
          <div className="pt-2 text-foreground">{body}</div>
        </ExpandableDetails>
      ) : (
        <>
          {name}
          {body}
        </>
      )}
    </li>
  );
}

/**
 * Where a deposit went, strategy by strategy: what was spent on buys, what waits for a buy or for a move to its chain and how far
 * it is, what stays. One strategy shows its lines without its name.
 */
export function DepositSplitView({ depositId, chain }: { depositId: string; chain: ChainKey }) {
  const t = useT();
  const split = useDepositSplit(depositId);
  const strategies = useStrategies();
  if (split.isPending) return <Skeleton className="h-12 w-full" role="status" aria-label={t("activity.split.loading")} />;
  if (split.isError) return <p className="text-muted-foreground">{t("activity.split.loadFailed")}</p>;
  const list = split.data.strategies;
  return (
    <section className="flex flex-col gap-2" aria-label={t("activity.split.title")}>
      <h3 className="text-sm font-medium">{t("activity.split.title")}</h3>
      {list.length === 0 ? (
        <p className="text-muted-foreground">{t("activity.split.none")}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {list.map((a) => (
            <Allocation
              key={a.strategyId}
              a={a}
              many={list.length > 1}
              fold={list.filter((x) => x.parts.length > 0).length > 1}
              from={chain}
              strategy={strategies.data?.find((s) => s.id === a.strategyId)}
            />
          ))}
        </ul>
      )}
      {split.data.moves?.map((m) => (
        <p key={m.id}>
          <Link
            to={`/activity?open=${m.id}`}
            className="rounded-sm font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          >
            {t("activity.move.link", { from: chainShortName(m.sourceChain), to: chainShortName(m.destChain) })}
          </Link>
        </p>
      ))}
    </section>
  );
}
