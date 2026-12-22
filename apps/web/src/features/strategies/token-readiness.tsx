import { type AssetReadiness, type AssetReadinessState, itemChain, type Strategy } from "@diversify/shared";
import { Link } from "react-router";
import { Skeleton } from "@/components/ui/skeleton";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { FinancialStatus } from "@/components/common/financial-status";
import { attentionAdvice, OPENS_BASKET, type TokenPlace } from "@/components/common/liquidity-status-words";
import { useBaskets } from "@/hooks/use-baskets";
import { TokenIcon } from "@/components/common/token-icon";
import { useStrategyReadiness } from "@/hooks/use-strategies";
import { formatUsd, timeUntil } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { basketStatus, READINESS_STATUS, readinessGroups } from "./overview-model";
import { activeBasketOf } from "./basket-mix";
import { useMarketClock } from "@/hooks/use-market";
import { cn } from "@/lib/utils";
import { holdDetail, nextBuyOfWindow, nextBuyShort, nextBuyText } from "./policy-model";
import { nowOnSchedule } from "./policy-schedule";
import { ScheduleStrip } from "./policy-strip";

/** One token behind a reason: its icon and symbol, what the next batch plans for it or when it is checked again. */
function TokenRow({ strategy, asset }: { strategy: Strategy; asset: AssetReadiness }) {
  const t = useT();
  const symbol = asset.symbol ?? t("home.recent.token");
  // A token set aside says its numbers (the premium against the limit, the smallest buy that would pass) before when it is looked at again.
  const side =
    asset.plannedUsd !== null
      ? formatUsd(asset.plannedUsd)
      : [holdDetail(asset.hold), asset.nextCheckAt ? t("strategies.readiness.nextCheck", { when: timeUntil(asset.nextCheckAt) }) : null]
          .filter(Boolean)
          .join(" · ") || null;
  return (
    <li className="flex items-center gap-2.5 text-sm">
      {asset.token === "cash" ? (
        <span className="size-5" aria-hidden="true" />
      ) : (
        <TokenIcon chain={strategy.chain} asset={asset.token} symbol={asset.symbol ?? undefined} size="sm" />
      )}
      <span className="min-w-0 flex-1 truncate font-medium">{symbol}</span>
      <span className="min-w-0 shrink text-right text-xs text-muted-foreground tabular-nums">{side}</span>
    </li>
  );
}

/**
 * Whether the basket is ready to buy, at a glance: ready of total with a bar, one status for the whole basket, the money available
 * against what a batch of the whole basket needs, and one line per reason with its count that opens on the tokens behind it. The
 * engine's own wording stays in Technical details.
 */
export function TokenReadiness({ strategy }: { strategy: Strategy }) {
  const t = useT();
  const { data, isPending, isError } = useStrategyReadiness(strategy.id);
  const clock = useMarketClock();
  const allBaskets = useBaskets().data ?? [];
  const active = activeBasketOf(strategy, allBaskets);
  const ids = strategy.allocation.mode === "basket" ? [strategy.allocation.basketId] : strategy.allocation.basketIds;
  // The active basket first, then the strategy's others (rotation): the one that holds the token gives its chain (a basket with
  // lanes may put it on another chain than the strategy's own) and is the one "Edit basket" opens.
  const own = [...(active ? [active] : []), ...allBaskets.filter((b) => b !== active && ids.includes(b.id))];
  const placeOf = (token: string): TokenPlace => {
    for (const b of own) {
      const item = b.items.find((i) => i.token === token);
      if (item) return { chain: itemChain(item, b), basketId: b.id };
    }
    return { chain: strategy.chain, basketId: null };
  };
  if (isPending)
    return (
      <div className="flex flex-col gap-3" role="status" aria-label={t("strategies.readiness.title")}>
        <Skeleton className="h-5 w-1/2" />
        <Skeleton className="h-1.5 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  if (isError || !data) return <p className="text-sm text-muted-foreground">{t("strategies.readiness.unavailable")}</p>;
  // An empty basket has nothing to be ready.
  if (data.assets.length === 0) return <p className="text-sm text-muted-foreground">{t("home.brief.noBasket")}</p>;
  const total = data.assets.length;
  const ready = data.assets.filter((a) => a.state === "ready").length;
  const status = basketStatus(data);
  const groups = readinessGroups(data);
  const pot = strategy.state.potUsd ?? 0;
  const basketNeeds = data.basketMinimum?.batchUsd ?? null;
  // The engine's own wording, once each, for Technical details.
  const raw = [
    serverText(data.potReason),
    serverText(data.stockWindow?.note),
    ...data.assets.map((a) => (a.reason && a.reason !== data.potReason ? `${a.symbol ?? a.token}: ${serverText(a.reason)}` : null)),
  ];
  // What the strategy's policy lets its stock buys do now, from the server's own reading of its window.
  const stockNext = data.stockWindow ? nextBuyOfWindow(data.stockWindow) : null;
  const reasons = [...new Set(raw.filter((r): r is string => Boolean(r)))];
  const label = (state: AssetReadinessState) => t(`strategies.readiness.label.${state}`);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <h3 className="text-sm font-medium">{t("strategies.readiness.title")}</h3>
            <p className="text-base font-semibold tabular-nums">
              <span aria-hidden="true">{t("strategies.overview.readyCount", { ready, total })}</span>
              <span className="sr-only">{t("strategies.readiness.summary", { ready, total })}</span>
            </p>
          </div>
          {/* biome-ignore lint/a11y/useSemanticElements: <meter> can't be styled alike in every browser; the role says the same. */}
          <div
            role="meter"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={ready}
            aria-label={t("strategies.readiness.summary", { ready, total })}
            className="flex h-1.5 max-w-48 min-w-20 flex-1 basis-24 gap-0.5 overflow-hidden rounded-full"
          >
            {/* One segment per token for small baskets, a plain bar for large ones. */}
            {total <= 24 ? (
              data.assets.map((a) => <span key={a.token} className={a.state === "ready" ? "flex-1 bg-success" : "flex-1 bg-muted-foreground/15"} />)
            ) : (
              <span className="relative flex-1 bg-muted-foreground/15">
                <span className="absolute inset-y-0 left-0 bg-success" style={{ width: `${(ready / Math.max(total, 1)) * 100}%` }} />
              </span>
            )}
          </div>
          {status === "ready" && (
            <FinancialStatus state="ready" className="max-w-full [&>span]:whitespace-normal">
              {t("strategies.readiness.allReady")}
            </FinancialStatus>
          )}
        </div>
        {stockNext && (
          <div className="flex flex-col gap-1.5 pt-1">
            <p className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
              <span>{t("strategies.stockWait.label")}</span>
              <span aria-hidden="true" className={cn("tabular-nums", stockNext.now && "font-medium text-foreground")}>
                {nextBuyShort(stockNext, clock.now)}
              </span>
              <span className="sr-only">{nextBuyText(stockNext, clock.now)}</span>
            </p>
            {clock.coverage && <ScheduleStrip policy={strategy.pricingPolicy} coverage={clock.coverage} marker={nowOnSchedule(clock.now)} />}
          </div>
        )}
        {ready < total && (
          <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm tabular-nums">
            <div className="flex gap-1.5">
              <dt className="text-muted-foreground">{t("strategies.readiness.available")}</dt>
              <dd className="font-medium">{formatUsd(pot)}</dd>
            </div>
            {basketNeeds !== null && basketNeeds > pot && (
              <div className="flex gap-1.5">
                <dt className="text-muted-foreground">{t("strategies.readiness.basketNeeds")}</dt>
                <dd className="font-medium">≈{formatUsd(basketNeeds)}</dd>
              </div>
            )}
          </dl>
        )}
      </div>

      {status !== "ready" && groups.length > 0 && (
        <ul className="flex flex-col divide-y border-t border-border/70" aria-label={t("strategies.readiness.waiting")}>
          {groups.map((g) => {
            const tokens = data.assets.filter((a) => a.state === g.state);
            const group = data.groups.find((x) => x.state === g.state);
            // What needs the owner is said at once, under the line, with the way to act on it; normal waiting stays quiet.
            const advice = attentionAdvice(tokens, placeOf, t);
            return (
              <li key={g.state} className="flex flex-col gap-1.5 py-2.5">
                <ExpandableDetails
                  summary={
                    <FinancialStatus state={READINESS_STATUS[g.state]} className="text-foreground">
                      {label(g.state)}
                    </FinancialStatus>
                  }
                  aside={<span className="text-sm font-semibold text-foreground tabular-nums">{g.count}</span>}
                >
                  <div className="flex flex-col gap-2 pl-6">
                    {(group?.kept || group?.nextCheckAt) && (
                      <p className="text-xs text-muted-foreground">
                        {group.kept && t("strategies.readiness.groupKept")}
                        {group.kept && group.nextCheckAt && " "}
                        {group.nextCheckAt && `${t("strategies.readiness.nextCheck", { when: timeUntil(group.nextCheckAt) })}.`}
                      </p>
                    )}
                    <ul className="flex flex-col gap-2">
                      {tokens.map((a) => (
                        <TokenRow key={a.token} strategy={strategy} asset={a} />
                      ))}
                    </ul>
                  </div>
                </ExpandableDetails>
                {advice.map((a) => (
                  <p key={a.key} className="pl-6 text-xs text-muted-foreground">
                    {a.meaning} {a.todo}
                    {a.basketId && OPENS_BASKET.has(a.action) && (
                      <>
                        {" "}
                        <Link
                          to={`/strategies/baskets?edit=${encodeURIComponent(a.basketId)}`}
                          className="font-medium whitespace-nowrap text-foreground underline underline-offset-2"
                        >
                          {t("liquidity.status.editBasket")}
                        </Link>
                      </>
                    )}
                  </p>
                ))}
              </li>
            );
          })}
        </ul>
      )}

      {reasons.length > 0 && (
        <ExpandableDetails summary={t("wallets.transfer.technicalDetails")} summaryClassName="text-xs">
          <ul className="flex flex-col gap-1 font-mono text-xs break-words text-muted-foreground [overflow-wrap:anywhere]">
            {reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </ExpandableDetails>
      )}
    </div>
  );
}
