import type { DepositAllocation, DepositPart } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { Skeleton } from "@/components/ui/skeleton";
import { useDepositSplit } from "@/hooks/use-activity";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatDateTime, formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";

/** What a part waits for or is: its status, then the engine's reason or the time of the next buy. */
function PartStatus({ part, min }: { part: DepositPart; min: number | null }) {
  const t = useT();
  const status =
    part.status === "ignored"
      ? min !== null
        ? t("activity.split.ignored", { min: formatUsd(min) })
        : t("activity.split.ignoredNoMin")
      : t(`activity.split.${part.status}`);
  const detail = part.nextAt ? t("activity.split.nextAt", { at: formatDateTime(part.nextAt) }) : serverText(part.reason);
  return (
    <p className="text-xs text-muted-foreground">
      {status}
      {detail && <> · {detail}</>}
    </p>
  );
}

function Allocation({ a, many }: { a: DepositAllocation; many: boolean }) {
  const t = useT();
  return (
    <li className="flex min-w-0 flex-col gap-1.5" data-testid={`split-${a.strategyId}`}>
      {many && (
        <p className="flex min-w-0 items-baseline justify-between gap-3">
          <span className="truncate font-medium">{a.name}</span>
          <span className="tabular-nums">{formatUsd(a.usd)}</span>
        </p>
      )}
      {a.state === "paused" ? (
        <p className="text-xs text-muted-foreground">
          {!many && <span className="font-medium text-foreground">{a.name} · </span>}
          {a.pickup ? t("activity.split.paused") : t("activity.split.pausedLost")}
        </p>
      ) : a.parts.length > 0 && a.parts.every((p) => p.status === "ignored") ? (
        // Dust is set aside whole: one line, not one per chain.
        <p className="flex min-w-0 items-baseline justify-between gap-3 text-muted-foreground">
          <span>{a.minDepositUsd !== null ? t("activity.split.ignored", { min: formatUsd(a.minDepositUsd) }) : t("activity.split.ignoredNoMin")}</span>
          {!many && <span className="tabular-nums">{formatUsd(a.usd)}</span>}
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {a.parts.map((p) => (
            <li key={`${p.status}:${p.chain}`} className="flex min-w-0 flex-col">
              <span className="flex min-w-0 items-center justify-between gap-3">
                <span className="inline-flex min-w-0 items-center gap-2">
                  <ChainIcon chain={p.chain} size={16} />
                  <span className="truncate">{chainShortName(p.chain)}</span>
                </span>
                <span className="tabular-nums">{formatUsd(p.usd)}</span>
              </span>
              <span className="pl-6">
                <PartStatus part={p} min={a.minDepositUsd} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * Where a deposit went, strategy by strategy: each chain's part with where it stands (waiting for the scheduled buy, bought, held for
 * a transfer, in transit, kept as cash, set aside), or that the strategy was paused. One strategy shows its parts without its name.
 */
export function DepositSplitView({ depositId }: { depositId: string }) {
  const t = useT();
  const split = useDepositSplit(depositId);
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
            <Allocation key={a.strategyId} a={a} many={list.length > 1} />
          ))}
        </ul>
      )}
    </section>
  );
}
