import { Link } from "react-router";
import type { UseQueryResult } from "@tanstack/react-query";
import { ArrowRightIcon, ClockIcon, PlusIcon, RepeatIcon } from "lucide-react";
import type { Basket, Strategy } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ChainIcon } from "@/components/common/chain-icon";
import { SectionHead, Surface } from "@/components/common/section";
import { WidgetEmpty } from "./widget-parts";
import { ErrorState } from "@/components/common/states";
import { TokenStack } from "@/components/common/token-stack";
import { useToggleStrategy } from "@/hooks/use-strategies";
import { formatUsd, timeUntil } from "@/lib/format";
import { tokenChain } from "@/features/strategies/basket-mix";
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

function StrategyRow({ strategy: s, baskets }: { strategy: Strategy; baskets: Basket[] }) {
  const t = useT();
  const toggle = useToggleStrategy();
  const basketId = s.allocation.mode === "basket" ? s.allocation.basketId : s.state.activeBasketId;
  const basket = baskets.find((b) => b.id === basketId);
  const tokens = basket?.items.map((i) => i.token) ?? [];
  const next = s.enabled ? nextBuy(s) : null;
  const reason = s.enabled ? serverText(s.state.waitingReason) : null;

  return (
    // Stretched link: the whole row opens Strategies, the switch stays its own control above it.
    <li
      className={cn(
        "relative flex items-center gap-4 px-5 py-4 transition-colors hover:bg-muted/50 sm:col-span-4 sm:grid sm:grid-cols-subgrid sm:gap-x-5 sm:px-7 sm:py-5",
        !s.enabled && "bg-muted/30",
      )}
    >
      <span className="hidden shrink-0 sm:flex sm:min-w-12">
        {tokens.length > 0 ? (
          <TokenStack chain={s.chain} tokens={tokens} chains={tokens.map((token) => tokenChain(s, basket, token))} size="md" max={4} />
        ) : (
          <ChainIcon chain={s.chain} size={32} />
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Link to="/strategies" className="truncate text-base font-semibold outline-none after:absolute after:inset-0 focus-visible:after:bg-foreground/10">
          {s.name}
        </Link>
        <p className={cn("flex min-w-0 items-center gap-1.5 text-sm", reason ? "text-info" : "text-muted-foreground")} title={reason ?? undefined}>
          <ChainIcon chain={s.chain} size={14} className="sm:hidden" />
          <span className="truncate">{!s.enabled ? t("home.brief.paused") : (reason ?? basket?.name ?? t("home.brief.noBasket"))}</span>
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1 text-right">
        <p className="text-lg leading-none font-semibold tabular-nums">{formatUsd(s.state.potUsd ?? 0)}</p>
        <p className="flex items-center gap-1 text-sm text-muted-foreground">
          {next ? (
            <>
              <ClockIcon className="size-3.5" aria-hidden="true" />
              <span className="tabular-nums">{next}</span>
            </>
          ) : (
            <span>{t("home.brief.inPot")}</span>
          )}
        </p>
      </div>
      <Switch
        className="relative z-10"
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
    <section aria-labelledby="home-strategies" className="flex flex-col gap-4">
      <SectionHead
        id="home-strategies"
        title={t("nav.strategies")}
        action={
          <Button asChild variant="ghost" size="lg">
            <Link to="/strategies">
              {t("home.brief.all")} <ArrowRightIcon data-icon="inline-end" />
            </Link>
          </Button>
        }
      />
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
        <Surface className="overflow-hidden">
          {/* From sm the rows share one grid: the token column is as wide as the widest stack, so every name starts on one line. */}
          <ul className="divide-y divide-border/70 sm:grid sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]">
            {rows.slice(0, SHOWN).map((s) => (
              <StrategyRow key={s.id} strategy={s} baskets={baskets} />
            ))}
          </ul>
          {more > 0 && (
            <Link
              to="/strategies"
              className="block border-t border-border/70 px-7 py-3.5 text-center text-sm font-medium text-muted-foreground outline-none transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:bg-foreground/10"
            >
              {t.plural("home.brief.more", more)}
            </Link>
          )}
        </Surface>
      )}
    </section>
  );
}
