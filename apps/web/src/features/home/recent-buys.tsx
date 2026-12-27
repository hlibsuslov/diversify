import { CheckIcon, ExternalLinkIcon, ReceiptTextIcon } from "lucide-react";
import { explorerUrl, formatUnits, NATIVE, type Execution } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ChainIcon } from "@/components/common/chain-icon";
import { Widget, WidgetEmpty, WidgetLink } from "./widget-parts";
import { ErrorState } from "@/components/common/states";
import { ExecutionStatusBadge } from "@/components/common/status-badges";
import { TokenIcon } from "@/components/common/token-icon";
import { useExecutions } from "@/hooks/use-activity";
import { useAssetMetaState } from "@/hooks/use-tokens";
import { formatDateTime, formatUsd, timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";

const SHOWN = 6;
const BUY_KINDS: Execution["kind"][] = ["auto_buy", "manual_buy"];

function BuyRow({ ex }: { ex: Execution }) {
  const t = useT();
  const { meta, pending } = useAssetMetaState(ex.chain, ex.assetOut);
  const out = ex.actualOut ?? ex.expectedOut;
  const done = ex.status === "confirmed";

  return (
    <li className="flex items-center gap-3 px-4 py-2.5 @md:gap-4 @md:px-5">
      <span className="relative shrink-0">
        <TokenIcon chain={ex.chain} asset={ex.assetOut ?? NATIVE} symbol={meta?.symbol} size="lg" />
        <ChainIcon chain={ex.chain} size={16} className="absolute -right-1 -bottom-1 rounded-full bg-card ring-2 ring-card" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="text-[15px] wrap-anywhere font-semibold tabular-nums">
          {meta && out ? (
            <>
              {formatUnits(out, meta.decimals, 4)} <span className="font-medium text-muted-foreground">{meta.symbol}</span>
            </>
          ) : pending ? (
            <Skeleton className="h-5 w-28" />
          ) : (
            <span className="text-muted-foreground">{meta?.symbol ?? t("home.recent.token")}</span>
          )}
        </div>
        <p className="text-[13px] text-muted-foreground tabular-nums">{formatUsd(ex.usdValue)}</p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-0.5 text-right">
        {done ? (
          <span className="flex items-center gap-1 text-sm text-success">
            <CheckIcon className="size-4" aria-hidden="true" />
            <span className="sr-only @sm:not-sr-only">{t("status.execution.confirmed")}</span>
          </span>
        ) : (
          <ExecutionStatusBadge status={ex.status} />
        )}
        <time title={formatDateTime(ex.createdAt)} dateTime={ex.createdAt} className="text-[13px] text-muted-foreground tabular-nums">
          {timeAgo(ex.createdAt)}
        </time>
      </div>
      {ex.txHash && ex.chain !== "mock" ? (
        <Button asChild variant="ghost" size="icon" className="-mr-2">
          <a href={explorerUrl(ex.chain, "tx", ex.txHash)} target="_blank" rel="noreferrer noopener" aria-label={t("home.recent.viewTx")}>
            <ExternalLinkIcon />
          </a>
        </Button>
      ) : (
        <span className="-mr-2 size-8 shrink-0" aria-hidden="true" />
      )}
    </li>
  );
}

/** The last few buys: what came in, what it was worth, whether it went through. */
export function RecentBuys() {
  const t = useT();
  const q = useExecutions({ limit: 30, offset: 0 });
  const buys = (q.data?.items ?? []).filter((e) => BUY_KINDS.includes(e.kind)).slice(0, SHOWN);

  return (
    <Widget id="home-recent" title={t("home.recent.title")} action={<WidgetLink to="/activity">{t("nav.activity")}</WidgetLink>}>
      {q.isPending ? (
        <div className="flex flex-col gap-3" role="status" aria-label={t("home.recent.loading")}>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-[72px] rounded-3xl" />
          ))}
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} className="rounded-3xl" />
      ) : buys.length === 0 ? (
        <WidgetEmpty icon={ReceiptTextIcon} title={t("home.recent.none")} description={t("home.recent.noneDesc")} />
      ) : (
        <div className="overflow-hidden">
          <ul>
            {buys.map((ex) => (
              <BuyRow key={ex.id} ex={ex} />
            ))}
          </ul>
        </div>
      )}
    </Widget>
  );
}
