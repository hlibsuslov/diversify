import { Link } from "react-router";
import { ArrowRightIcon, CheckIcon, ExternalLinkIcon, ReceiptTextIcon } from "lucide-react";
import { explorerUrl, formatUnits, NATIVE, type Execution } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ChainIcon } from "@/components/common/chain-icon";
import { SectionHead, Surface } from "@/components/common/section";
import { ErrorState } from "@/components/common/states";
import { ExecutionStatusBadge } from "@/components/common/status-badges";
import { TokenIcon } from "@/components/common/token-icon";
import { useExecutions } from "@/hooks/use-activity";
import { useAssetMetaState } from "@/hooks/use-tokens";
import { formatUsd, timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";

const SHOWN = 6;
const BUY_KINDS: Execution["kind"][] = ["auto_buy", "manual_buy"];

function BuyRow({ ex }: { ex: Execution }) {
  const t = useT();
  const { meta, pending } = useAssetMetaState(ex.chain, ex.assetOut);
  const out = ex.actualOut ?? ex.expectedOut;
  const done = ex.status === "confirmed";

  return (
    <li className="flex items-center gap-4 px-5 py-4 sm:gap-5 sm:px-7">
      <span className="relative shrink-0">
        <TokenIcon chain={ex.chain} asset={ex.assetOut ?? NATIVE} symbol={meta?.symbol} size="lg" />
        <ChainIcon chain={ex.chain} size={16} className="absolute -right-1 -bottom-1 rounded-full bg-card ring-2 ring-card" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="truncate text-base font-semibold tabular-nums">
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
        <p className="text-sm text-muted-foreground tabular-nums">{formatUsd(ex.usdValue)}</p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1 text-right">
        {done ? (
          <span className="flex items-center gap-1 text-sm text-success">
            <CheckIcon className="size-4" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">{t("status.execution.confirmed")}</span>
          </span>
        ) : (
          <ExecutionStatusBadge status={ex.status} />
        )}
        <time dateTime={ex.createdAt} className="text-sm text-muted-foreground tabular-nums">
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
    <section aria-labelledby="home-recent" className="flex flex-col gap-4">
      <SectionHead
        id="home-recent"
        title={t("home.recent.title")}
        action={
          <Button asChild variant="ghost" size="lg">
            <Link to="/activity">
              {t("nav.activity")} <ArrowRightIcon data-icon="inline-end" />
            </Link>
          </Button>
        }
      />
      {q.isPending ? (
        <div className="flex flex-col gap-3" role="status" aria-label={t("home.recent.loading")}>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-[72px] rounded-3xl" />
          ))}
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} className="rounded-3xl" />
      ) : buys.length === 0 ? (
        <Surface className="flex flex-col items-center gap-3 px-6 py-12 text-center">
          <span className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <ReceiptTextIcon className="size-5" aria-hidden="true" />
          </span>
          <p className="text-lg font-semibold">{t("home.recent.none")}</p>
          <p className="text-muted-foreground">{t("home.recent.noneDesc")}</p>
        </Surface>
      ) : (
        <Surface className="overflow-hidden">
          <ul className="divide-y divide-border/70">
            {buys.map((ex) => (
              <BuyRow key={ex.id} ex={ex} />
            ))}
          </ul>
        </Surface>
      )}
    </section>
  );
}
