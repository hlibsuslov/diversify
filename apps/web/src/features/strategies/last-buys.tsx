import { CheckIcon } from "lucide-react";
import { NATIVE, formatUnits, type Execution, type Strategy } from "@diversify/shared";
import { Skeleton } from "@/components/ui/skeleton";
import { ExecutionStatusBadge } from "@/components/common/status-badges";
import { TokenIcon } from "@/components/common/token-icon";
import { useExecutions } from "@/hooks/use-activity";
import { useAssetMetaState } from "@/hooks/use-tokens";
import { formatDateTime, formatUsd, timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { cn } from "@/lib/utils";
import { Heading } from "./strategy-ui";

const BUY_KINDS = ["auto_buy", "manual_buy"];

function LastBuy({ ex }: { ex: Execution }) {
  const t = useT();
  const { meta, pending } = useAssetMetaState(ex.chain, ex.assetOut);
  const out = ex.actualOut ?? ex.expectedOut;
  return (
    <li className="flex items-center gap-3">
      <TokenIcon chain={ex.chain} asset={ex.assetOut ?? NATIVE} symbol={meta?.symbol} size="md" />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="truncate text-sm font-medium tabular-nums">
          {meta && out ? (
            <>
              {formatUnits(out, meta.decimals, 4)} <span className="text-muted-foreground">{meta.symbol}</span>
            </>
          ) : pending ? (
            <Skeleton className="h-4 w-24" />
          ) : (
            <span className="text-muted-foreground">{meta?.symbol ?? t("home.recent.token")}</span>
          )}
        </div>
        <p className="text-xs text-muted-foreground tabular-nums">
          {formatUsd(ex.usdValue)} · <time dateTime={ex.createdAt}>{timeAgo(ex.createdAt)}</time>
        </p>
        {/* Why a buy did not happen, in the engine's words, when it says. */}
        {(ex.status === "skipped" || ex.status === "failed") && ex.error && (
          <p className="truncate text-xs text-muted-foreground" title={serverText(ex.error)}>
            {serverText(ex.error)}
          </p>
        )}
      </div>
      {ex.status === "confirmed" ? (
        <span className="text-success">
          <CheckIcon className="size-4" aria-hidden="true" />
          <span className="sr-only">{t("status.execution.confirmed")}</span>
        </span>
      ) : (
        <ExecutionStatusBadge status={ex.status} />
      )}
    </li>
  );
}

/**
 * The last few buys of a strategy, newest first, each with its delivery state.
 * `className` and `listClassName` let a card lay the list out in columns.
 */
export function LastBuys({
  strategy: s,
  count = 3,
  showBatch = false,
  className,
  listClassName,
  skeletonClassName,
}: {
  strategy: Strategy;
  count?: number;
  showBatch?: boolean;
  className?: string;
  listClassName?: string;
  skeletonClassName?: string;
}) {
  const t = useT();
  const q = useExecutions({ strategyId: s.id, limit: 12, offset: 0 });
  const buys = (q.data?.items ?? []).filter((e) => BUY_KINDS.includes(e.kind)).slice(0, count);
  return (
    <div className={cn("flex min-w-0 flex-col gap-3", className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <Heading>{t("strategies.cards.lastBuys")}</Heading>
        {showBatch && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {t("strategies.status.lastBatch")} · {s.state.lastBatchAt ? formatDateTime(s.state.lastBatchAt) : t("strategies.status.noneYet")}
          </span>
        )}
      </div>
      {q.isPending ? (
        <div className={cn("flex flex-col gap-3", skeletonClassName)} role="status" aria-label={t("home.recent.loading")}>
          {Array.from({ length: count }, (_, i) => (
            <Skeleton key={i} className="h-9" />
          ))}
        </div>
      ) : q.isError ? (
        <p className="text-sm text-muted-foreground">{t("strategies.cards.buysFailed")}</p>
      ) : buys.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("strategies.cards.noBuys")}</p>
      ) : (
        <ul className={cn("flex flex-col gap-3", listClassName)}>
          {buys.map((ex) => (
            <LastBuy key={ex.id} ex={ex} />
          ))}
        </ul>
      )}
    </div>
  );
}
