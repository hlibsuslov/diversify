import { useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import { CASH, type Basket, type Strategy, type Wallet } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ChainIcon } from "@/components/common/chain-icon";
import { TokenStack } from "@/components/common/token-stack";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { StrategyCardLarge } from "./strategy-card-large";
import { activeBasketOf, tokenChain } from "./basket-mix";
import { CardControls, OPEN_LINK, type CardActions } from "./strategy-card-parts";
import { PotGlance, StrategyRules } from "./strategy-glance";
import { StockPolicyLine } from "./stock-policy-line";
import { basketName, StatusPill } from "./strategy-state";

interface Props extends CardActions {
  strategy: Strategy;
  baskets: Basket[];
  walletLabel: string;
  /** The deposit wallet; the large card shows its address and gas. */
  wallet?: Wallet | undefined;
  /** Other strategies that deposit into the same address. */
  sharedWith?: number;
  variant?: "solo" | "large" | "compact" | "dense" | "list";
}

/** One strategy at a glance. The whole card opens the strategy; the switch and menu stay their own controls. */
export function StrategyCard({ variant = "compact", wallet, sharedWith = 0, ...props }: Props) {
  if (variant === "solo" || variant === "large")
    return (
      <StrategyCardLarge
        solo={variant === "solo"}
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
        onDuplicate={props.onDuplicate}
      />
    );
  if (variant === "list") return <StrategyRow {...props} />;
  return <CompactCard dense={variant === "dense"} {...props} />;
}

type SummaryProps = Omit<Props, "variant" | "wallet" | "sharedWith">;

function BasketSummary({ strategy: s, baskets, small = false }: Pick<Props, "strategy" | "baskets"> & { small?: boolean }) {
  const t = useT();
  const active = activeBasketOf(s, baskets);
  const tokens = active?.items.map((i) => i.token).filter((token) => token !== CASH) ?? [];
  const buys =
    s.allocation.mode === "basket"
      ? (basketName(baskets, s.allocation.basketId) ?? t("strategies.card.deletedBasket"))
      : active
        ? t("strategies.card.rotationNow", { count: s.allocation.basketIds.length, name: active.name })
        : t("strategies.card.rotation", { count: s.allocation.basketIds.length });

  return (
    <div className="flex min-w-0 items-center gap-2">
      <TokenStack size={small ? "sm" : "md"} chain={s.chain} tokens={tokens} chains={tokens.map((token) => tokenChain(s, active, token))} />
      <span title={buys} className="line-clamp-2 min-w-0 text-sm font-medium wrap-anywhere">
        {buys}
      </span>
    </div>
  );
}

function CompactCard({ strategy: s, baskets, walletLabel, dense, ...actions }: SummaryProps & { dense: boolean }) {
  // Share five tracks with the neighbouring card: header, pot, two rule rows and basket.
  return (
    <Card
      className={cn(
        "md:row-span-5 md:grid md:grid-rows-subgrid relative h-full min-w-0 cursor-pointer transition-colors hover:ring-foreground/25",
        dense && "rounded-2xl [--card-spacing:--spacing(3.5)]",
        !s.enabled && "bg-muted/40",
      )}
    >
      <CardContent className={cn("flex h-full flex-col gap-4 md:row-span-5 md:grid md:grid-rows-subgrid", dense && "gap-3")}>
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 sm:gap-y-0 sm:gap-x-3">
          <ChainIcon chain={s.chain} size={24} className="mt-0.5 shrink-0 sm:row-span-2" />
          <div className="contents">
            <button
              type="button"
              onClick={() => actions.onOpen(s)}
              // Keep the full title available on hover.
              title={s.name}
              className={cn(
                OPEN_LINK,
                "min-w-0 line-clamp-3 text-base xl:text-lg leading-snug font-semibold after:rounded-xl sm:line-clamp-2 wrap-anywhere",
                dense && "xl:text-base",
              )}
            >
              {s.name}
            </button>
            <span className="col-span-full row-start-2 flex min-w-0 items-center gap-2 text-xs text-muted-foreground sm:col-start-2 sm:col-end-4">
              <span className="min-w-0 truncate">{walletLabel}</span>
              <StatusPill strategy={s} />
            </span>
          </div>
          <CardControls strategy={s} {...actions} />
        </div>

        <PotGlance strategy={s} variant={dense ? "dense" : "compact"} />
        <StrategyRules strategy={s} className={cn("md:row-span-2 md:grid-rows-subgrid sm:grid-cols-2", dense && "grid-cols-2 gap-x-2 gap-y-2")} />
        <div className="flex min-w-0 flex-wrap content-start items-center justify-between gap-2 border-t border-border/60 pt-3">
          <BasketSummary strategy={s} baskets={baskets} small={dense} />
          <StockPolicyLine strategy={s} baskets={baskets} className="flex-wrap gap-y-1" />
        </div>
      </CardContent>
    </Card>
  );
}

/** Opening a strategy and expanding its rules are independent, as are the switch and the menu. */
function StrategyRow({ strategy: s, baskets, walletLabel, ...actions }: SummaryProps) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  return (
    <Card
      className={cn(
        "relative grid min-w-0 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 rounded-2xl px-4 transition-colors hover:ring-foreground/25 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,1.4fr)_auto] lg:gap-x-5",
        !s.enabled && "bg-muted/40",
      )}
    >
      <div className="contents lg:grid lg:min-w-0 lg:gap-1">
        <div className="flex min-w-0 items-start gap-2.5">
          <ChainIcon chain={s.chain} size={24} className="max-lg:hidden" />
          <button
            type="button"
            onClick={() => actions.onOpen(s)}
            title={s.name}
            className={cn(OPEN_LINK, "line-clamp-3 text-base font-semibold leading-snug wrap-anywhere after:rounded-2xl lg:line-clamp-2")}
          >
            {s.name}
          </button>
        </div>
        <div className="col-span-full flex min-w-0 items-center gap-2 text-xs text-muted-foreground lg:ml-8.5">
          <ChainIcon chain={s.chain} size={18} className="lg:hidden" />
          <span className="min-w-0 truncate">{walletLabel}</span>
          <StatusPill strategy={s} />
        </div>
      </div>
      <div className="col-span-full flex min-w-0 flex-col gap-1.5 max-lg:row-start-3 max-lg:pr-11 lg:col-span-1">
        <BasketSummary strategy={s} baskets={baskets} small />
        <StockPolicyLine strategy={s} baskets={baskets} className="flex-wrap gap-y-1" />
      </div>
      <div className="col-span-full min-w-0 lg:col-span-1">
        <PotGlance strategy={s} variant="list" />
      </div>
      <div className="contents lg:relative lg:z-10 lg:flex lg:items-center lg:gap-1">
        <div className="col-start-2 row-start-1 self-start lg:self-center">
          <CardControls strategy={s} {...actions} />
        </div>
        <Button
          size="icon"
          variant="ghost"
          className="relative z-10 col-start-2 row-start-3 justify-self-end"
          aria-expanded={expanded}
          aria-label={`${t("strategies.cards.rules")} · ${s.name}`}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDownIcon aria-hidden="true" className={cn("transition-transform", expanded && "rotate-180")} />
        </Button>
      </div>
      {expanded && <StrategyRules strategy={s} className="col-span-full mt-1 border-t pt-3 sm:grid-cols-2 lg:mt-2 lg:grid-cols-4" />}
    </Card>
  );
}
