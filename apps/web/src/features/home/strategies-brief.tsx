import { Link } from "react-router";
import type { UseQueryResult } from "@tanstack/react-query";
import {
  ClockIcon,
  XIcon,
  CircleDollarSignIcon,
  ChevronDownIcon,
  CirclePauseIcon,
  CircleAlertIcon,
  TargetIcon,
  ArrowDownToLineIcon,
  PlusIcon,
  RepeatIcon,
} from "lucide-react";
import { CASH, itemChain, type Basket, type Strategy } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ChainIcon } from "@/components/common/chain-icon";
import { Widget, WidgetEmpty, WidgetLink } from "./widget-parts";
import { ErrorState } from "@/components/common/states";
import { AssetSymbol } from "@/components/common/token-amount";
import { TokenStack } from "@/components/common/token-stack";
import { useToggleStrategy } from "@/hooks/use-strategies";
import { formatPct, formatUsd, timeUntil } from "@/lib/format";
import { chainShortName } from "@/features/wallets/chain-names";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { activeBasketOf } from "@/features/strategies/basket-mix";
import { tNow, useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { cn } from "@/lib/utils";

const SHOWN = 5;

/** When the next buy happens, in two or three words. */
function nextBuy(s: Strategy): string | null {
  if (s.state.nextRunAt) return timeUntil(s.state.nextRunAt);
  if (s.schedule.mode === "threshold") return tNow("home.brief.nextAt", { amount: formatUsd(s.schedule.minBatchUsd) });
  if (s.schedule.mode === "per_deposit") return tNow("home.brief.onDeposit");
  return null;
}

function BasketPreview({ strategy: s, basket }: { strategy: Strategy; basket: Basket }) {
  const t = useT();
  const items = [...basket.items].sort((a, b) => b.weightBps - a.weightBps);
  const tokens = items.filter((i) => i.token !== CASH);
  const label = t("home.brief.composition", { name: s.name });
  return (
    <Popover>
      <PopoverTrigger
        aria-label={label}
        className="relative flex min-w-0 items-center gap-1 rounded-lg outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted @max-2xl:after:absolute @max-2xl:after:inset-x-0 @max-2xl:after:-inset-y-1.5 @2xl:col-start-2 @2xl:row-span-2 @2xl:row-start-1 @2xl:min-h-11 @2xl:px-1.5"
      >
        <span className="truncate @2xl:hidden">{basket.name}</span>
        <TokenStack
          className="hidden @2xl:inline-flex"
          chain={s.chain}
          tokens={tokens.map((i) => i.token)}
          chains={tokens.map((i) => itemChain(i, basket))}
          size="lg"
          max={3}
        />
        {tokens.length === 0 && <CircleDollarSignIcon className="hidden size-5 @2xl:block" aria-hidden="true" />}
        <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent
        aria-label={label}
        collisionPadding={12}
        className="max-h-[min(28rem,var(--radix-popover-content-available-height))] w-88 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-2xl p-4"
      >
        <div className="flex items-center justify-between gap-3">
          <p className="font-semibold wrap-anywhere">{basket.name}</p>
          <PopoverClose asChild>
            <Button size="icon-sm" variant="ghost" className="-mr-1 text-muted-foreground" aria-label={t("common.close")}>
              <XIcon />
            </Button>
          </PopoverClose>
        </div>
        <ul className="flex flex-col gap-2.5">
          {items.map((item) => {
            const chain = itemChain(item, basket);
            const weight = item.weightBps / 100;
            return (
              <li key={`${chain}:${item.token}`} className="grid grid-cols-[minmax(0,1fr)_auto_4rem] items-center gap-2">
                {item.token === CASH ? (
                  <span className="col-span-2 flex items-center gap-1.5 font-medium">
                    <CircleDollarSignIcon aria-hidden="true" className="size-6 text-muted-foreground" />
                    {t("baskets.bar.stablecoins")}
                  </span>
                ) : (
                  <>
                    <AssetSymbol chain={chain} asset={item.token} iconSize="md" className="wrap-anywhere" />
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <ChainIcon chain={chain} size={15} />
                      {chainShortName(chain)}
                    </span>
                  </>
                )}
                <span className="text-right font-medium tabular-nums">{formatPct(weight, { digits: Number.isInteger(weight) ? 0 : 2 })}</span>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

function StrategyRow({ strategy: s, baskets }: { strategy: Strategy; baskets: Basket[] }) {
  const t = useT();
  const toggle = useToggleStrategy();
  const basket = activeBasketOf(s, baskets);
  const Trigger = s.state.nextRunAt ? ClockIcon : s.schedule.mode === "threshold" ? TargetIcon : ArrowDownToLineIcon;
  const next = s.enabled ? nextBuy(s) : null;
  const reason = s.enabled ? serverText(s.state.waitingReason) : null;

  return (
    // Stretched link: the name and row open this strategy. The basket and switch have independent targets.
    <li
      className={cn(
        "relative grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-0.5 px-4 py-2.5 transition-colors hover:bg-muted/50 @md:gap-x-4 @md:px-5 @2xl:grid-cols-[minmax(0,1fr)_auto_minmax(6rem,auto)_auto]",
        !s.enabled && "bg-muted/30",
      )}
    >
      <Link
        to={`/strategies?edit=${encodeURIComponent(s.id)}`}
        className="min-w-0 text-[15px] font-semibold leading-snug wrap-anywhere outline-none after:absolute after:inset-0 focus-visible:after:bg-foreground/10"
      >
        {s.name}
      </Link>
      <div className="col-start-1 row-start-2 flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground @2xl:contents">
        <span className="flex min-w-0 items-start gap-1.5 @2xl:col-start-1 @2xl:row-start-2">
          <ChainIcon chain={s.chain} size={15} className="mt-0.5" />
          <span className="shrink-0 @max-md:sr-only">{chainShortName(s.chain)}</span>
          <span aria-hidden="true" className="@max-md:hidden">
            ·
          </span>
          {!s.enabled && (
            <span className="inline-flex items-center gap-1">
              <CirclePauseIcon aria-hidden="true" className="size-3.5" />
              {t("home.brief.paused")}
            </span>
          )}
          {reason && (
            <span className="flex min-w-0 items-start gap-1 wrap-anywhere text-info @max-2xl:hidden">
              <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              {reason}
            </span>
          )}
          {s.enabled && !reason && basket && <span className="hidden truncate @2xl:block">{basket.name}</span>}
          {s.enabled && !basket && !reason && <span className="truncate">{t("home.brief.noBasket")}</span>}
        </span>
        {basket && <BasketPreview strategy={s} basket={basket} />}
      </div>
      <div className="col-start-2 row-span-2 row-start-1 flex flex-col items-end gap-0.5 text-right tabular-nums @2xl:col-start-3">
        <p className="font-semibold">
          <span className="sr-only">{t("home.brief.inPot")} </span>
          {formatUsd(s.state.potUsd ?? 0)}
        </p>
        <p className="flex items-center gap-1 text-[13px] text-muted-foreground">
          {next ? (
            <>
              <Trigger className="size-3.5" aria-hidden="true" />
              {next}
            </>
          ) : (
            t("home.brief.inPot")
          )}
        </p>
      </div>
      {reason && (
        <p className="col-span-full row-start-3 mt-1 flex items-start gap-1 text-xs text-info wrap-anywhere @2xl:hidden">
          <CircleAlertIcon className="size-3.5 shrink-0" aria-hidden="true" />
          {reason}
        </p>
      )}
      <Switch
        size="sm"
        className="relative z-10 col-start-3 row-span-2 row-start-1 @2xl:col-start-4"
        checked={s.enabled}
        disabled={toggle.isPending}
        onCheckedChange={(enabled) => toggle.mutate({ id: s.id, enabled })}
        aria-label={t(s.enabled ? "home.brief.pause" : "home.brief.start", { name: s.name })}
      />
    </li>
  );
}

/** Strategies in brief: name, basket, pot, next buy or what it waits for, on/off. */
export function StrategiesBrief({ strategies, baskets }: { strategies: UseQueryResult<Strategy[]>; baskets: Basket[] }) {
  const t = useT();
  const { data, isPending, error, refetch } = strategies;
  const rows = [...(data ?? [])].sort((a, b) => Number(b.enabled) - Number(a.enabled) || (a.state.nextRunAt ?? "9").localeCompare(b.state.nextRunAt ?? "9"));
  const more = rows.length - SHOWN;

  return (
    <Widget id="home-strategies" title={t("nav.strategies")} action={<WidgetLink to="/strategies">{t("home.brief.all")}</WidgetLink>}>
      {isPending ? (
        <div className="flex flex-col gap-3" role="status" aria-label={t("home.brief.loading")}>
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-20 rounded-3xl" />
          ))}
        </div>
      ) : error ? (
        <ErrorState error={error} onRetry={() => void refetch()} className="rounded-3xl" />
      ) : rows.length === 0 ? (
        <WidgetEmpty
          icon={RepeatIcon}
          title={t("home.brief.none")}
          description={t("home.brief.noneDesc")}
          action={
            <Button asChild size="lg">
              <Link to="/strategies?new=1">
                <PlusIcon data-icon="inline-start" />
                {t("home.brief.newStrategy")}
              </Link>
            </Button>
          }
        />
      ) : (
        <div className="overflow-hidden">
          <ul>
            {rows.slice(0, SHOWN).map((s) => (
              <StrategyRow key={s.id} strategy={s} baskets={baskets} />
            ))}
          </ul>
          {more > 0 && (
            <Link
              to="/strategies"
              className="block px-5 py-2 text-center text-sm font-medium text-muted-foreground outline-none transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:bg-foreground/10"
            >
              {t.plural("home.brief.more", more)}
            </Link>
          )}
        </div>
      )}
    </Widget>
  );
}
