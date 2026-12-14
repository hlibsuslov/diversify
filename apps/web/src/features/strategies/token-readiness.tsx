import type { AssetReadiness, Strategy } from "@diversify/shared";
import { Skeleton } from "@/components/ui/skeleton";
import { TokenIcon } from "@/components/common/token-icon";
import { useStrategyReadiness } from "@/hooks/use-strategies";
import { formatUsd, timeUntil } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Heading } from "./strategy-ui";

const TONE: Record<AssetReadiness["state"], string> = {
  ready: "text-success",
  accumulating: "text-muted-foreground",
  awaiting_session: "text-muted-foreground",
  low_liquidity: "text-warning",
  needs_native: "text-warning",
  no_reference_price: "text-warning",
  no_route: "text-destructive",
  deferred: "text-warning",
  infrastructure_error: "text-destructive",
};

function Row({ strategy, asset, potReason }: { strategy: Strategy; asset: AssetReadiness; potReason: string | null }) {
  const t = useT();
  const symbol = asset.symbol ?? t("home.recent.token");
  return (
    <li className="flex items-start gap-3">
      {asset.token === "cash" ? (
        <span className="size-6" aria-hidden="true" />
      ) : (
        <TokenIcon chain={strategy.chain} asset={asset.token} symbol={asset.symbol ?? undefined} size="md" />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="font-medium">{symbol}</span>
          <span className={cn("text-xs", TONE[asset.state])}>{t(`strategies.readiness.state.${asset.state}`)}</span>
          {asset.plannedUsd !== null && <span className="text-xs text-muted-foreground tabular-nums">{formatUsd(asset.plannedUsd)}</span>}
        </p>
        {asset.reason && asset.reason !== potReason && (
          <p className="truncate text-xs text-muted-foreground" title={asset.reason}>
            {asset.reason}
          </p>
        )}
        {asset.nextCheckAt && <p className="text-xs text-muted-foreground">{t("strategies.readiness.nextCheck", { when: timeUntil(asset.nextCheckAt) })}</p>}
      </div>
    </li>
  );
}

/** Each basket token as the next batch sees it: ready, or why it waits and when it is checked again. */
export function TokenReadiness({ strategy }: { strategy: Strategy }) {
  const t = useT();
  const { data, isPending, isError } = useStrategyReadiness(strategy.id);
  if (isPending) return <Skeleton className="h-16 w-full" />;
  if (isError || !data) return <p className="text-sm text-muted-foreground">{t("strategies.readiness.unavailable")}</p>;
  const ready = data.assets.filter((a) => a.state === "ready");
  const waiting = data.assets.filter((a) => a.state !== "ready");
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <Heading>{t("strategies.readiness.title")}</Heading>
        <p className="text-sm">{t("strategies.readiness.summary", { ready: ready.length, total: data.assets.length })}</p>
        {data.potReason && <p className="text-xs text-muted-foreground">{data.potReason}</p>}
      </div>
      {data.groups.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label={t("strategies.readiness.waiting")}>
          {data.groups.map((g) => (
            // One line per reason; the tokens behind it on demand (a weekend basket of 20 stocks is one fact, not 20).
            <li key={g.state}>
              <details className="group/wait">
                <summary className="cursor-pointer list-none rounded-md text-sm focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                  <span className={cn("font-medium", TONE[g.state])}>
                    {t.plural("strategies.readiness.group", g.count, { state: t(`strategies.readiness.state.${g.state}`) })}
                  </span>
                  {g.kept && <span className="text-muted-foreground"> {t("strategies.readiness.groupKept")}</span>}
                  {g.nextCheckAt && <span className="text-muted-foreground"> {t("strategies.readiness.nextCheck", { when: timeUntil(g.nextCheckAt) })}.</span>}
                  <span className="ml-1 text-xs text-muted-foreground underline-offset-2 group-open/wait:hidden hover:underline">
                    {t("strategies.readiness.showTokens")}
                  </span>
                </summary>
                <ul className="mt-2 flex flex-col gap-2 pl-1">
                  {waiting
                    .filter((a) => a.state === g.state)
                    .map((a) => (
                      <Row key={a.token} strategy={strategy} asset={a} potReason={data.potReason} />
                    ))}
                </ul>
              </details>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
