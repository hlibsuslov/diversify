import { ClockIcon } from "lucide-react";
import { CASH, type Basket, type Strategy, type Wallet } from "@diversify/shared";
import { Card, CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { ChainIcon } from "@/components/common/chain-icon";
import { TokenStack } from "@/components/common/token-stack";
import { formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { StrategyCardLarge } from "./strategy-card-large";
import { CardControls, nextBuyText, OPEN_LINK, type CardActions } from "./strategy-card-parts";
import { basketName, idleLabel, potTarget } from "./strategy-state";
import { scheduleWords, sourceWords } from "./strategy-words";

interface Props extends CardActions {
  strategy: Strategy;
  baskets: Basket[];
  walletLabel: string;
  /** The deposit wallet; the large card shows its address and gas. */
  wallet?: Wallet | undefined;
  /** Other strategies that deposit into the same address. */
  sharedWith?: number;
  /** Large for a short list (full story), compact for a long one (a grid of summaries). */
  variant?: "large" | "compact";
}

/** One strategy at a glance. The whole card opens the strategy; the switch and menu stay their own controls. */
export function StrategyCard({ variant = "compact", wallet, sharedWith = 0, ...props }: Props) {
  if (variant === "large")
    return (
      <StrategyCardLarge
        strategy={props.strategy}
        baskets={props.baskets}
        wallet={wallet}
        walletLabel={props.walletLabel}
        sharedWith={sharedWith}
        onOpen={props.onOpen}
        onToggle={props.onToggle}
        onRunNow={props.onRunNow}
        onFund={props.onFund}
        onDelete={props.onDelete}
      />
    );
  return <CompactCard {...props} />;
}

function CompactCard({ strategy: s, baskets, walletLabel, ...actions }: Omit<Props, "variant" | "wallet" | "sharedWith">) {
  const t = useT();
  const activeId = s.allocation.mode === "basket" ? s.allocation.basketId : s.state.activeBasketId;
  const active = baskets.find((b) => b.id === activeId);
  const buys =
    s.allocation.mode === "basket"
      ? (basketName(baskets, s.allocation.basketId) ?? t("strategies.card.deletedBasket"))
      : active
        ? t("strategies.card.rotationNow", { count: s.allocation.basketIds.length, name: active.name })
        : t("strategies.card.rotation", { count: s.allocation.basketIds.length });
  const target = potTarget(s);
  const pot = s.state.potUsd ?? 0;
  const next = nextBuyText(s, t);

  return (
    <Card className={cn("relative h-full min-w-0 cursor-pointer transition-colors hover:ring-foreground/25", !s.enabled && "bg-muted/40")}>
      <CardContent className="flex h-full flex-col gap-4">
        <div className="flex items-start gap-3">
          <ChainIcon chain={s.chain} size={24} className="mt-0.5" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <button type="button" onClick={() => actions.onOpen(s)} className={cn(OPEN_LINK, "truncate text-base font-semibold after:rounded-xl")}>
              {s.name}
            </button>
            <span className="truncate text-sm text-muted-foreground">{walletLabel}</span>
          </div>
          <CardControls strategy={s} {...actions} />
        </div>

        <div className="flex items-center gap-3 rounded-lg bg-muted/50 px-3 py-2.5">
          <TokenStack chain={s.chain} tokens={active?.items.map((i) => i.token).filter((t) => t !== CASH) ?? []} />
          <span className="truncate text-sm font-medium">{buys}</span>
        </div>

        <p className="text-sm text-muted-foreground">
          {sourceWords(s)} &middot; {scheduleWords(s.schedule)}
          {s.allocation.mode === "rotation" && <> &middot; {t(`strategies.switchesEvery.${s.allocation.period}`)}</>}
        </p>

        <div className="mt-auto flex flex-col gap-2">
          <div className="flex items-baseline justify-between gap-2 text-sm">
            <span className="tabular-nums">
              <span className="text-lg font-semibold">{formatUsd(pot)}</span>
              {target !== null && <span className="text-muted-foreground"> {t("strategies.status.ofTarget", { target: formatUsd(target) })}</span>}
              <span className="text-xs text-muted-foreground"> {t("home.brief.inPot")}</span>
            </span>
            {s.enabled ? (
              next && (
                <span className="flex items-center gap-1 text-sm text-muted-foreground">
                  <ClockIcon className="size-3.5" aria-hidden="true" />
                  {next}
                </span>
              )
            ) : (
              <span className="text-sm text-muted-foreground">{t(idleLabel(s))}</span>
            )}
          </div>
          {target !== null && (
            <Progress
              value={Math.min(100, (pot / Math.max(target, 0.01)) * 100)}
              aria-label={t("strategies.status.potProgress", { pot: formatUsd(pot), target: formatUsd(target) })}
            />
          )}
          {s.state.waitingReason && <p className="text-xs text-info">{s.state.waitingReason}</p>}
        </div>
      </CardContent>
    </Card>
  );
}
