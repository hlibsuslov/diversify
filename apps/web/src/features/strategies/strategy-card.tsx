import { CASH, type Basket, type Strategy, type Wallet } from "@diversify/shared";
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
  /** Large for a short list (full story), compact for a long one (a grid of summaries). */
  variant?: "solo" | "large" | "compact";
}

/** One strategy at a glance. The whole card opens the strategy; the switch and menu stay their own controls. */
export function StrategyCard({ variant = "compact", wallet, sharedWith = 0, ...props }: Props) {
  if (variant !== "compact")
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
  return <CompactCard {...props} />;
}

function CompactCard({ strategy: s, baskets, walletLabel, ...actions }: Omit<Props, "variant" | "wallet" | "sharedWith">) {
  const t = useT();
  const active = activeBasketOf(s, baskets);
  const tokens = active?.items.map((i) => i.token).filter((token) => token !== CASH) ?? [];
  const buys =
    s.allocation.mode === "basket"
      ? (basketName(baskets, s.allocation.basketId) ?? t("strategies.card.deletedBasket"))
      : active
        ? t("strategies.card.rotationNow", { count: s.allocation.basketIds.length, name: active.name })
        : t("strategies.card.rotation", { count: s.allocation.basketIds.length });

  // Share five tracks with the neighbouring card: header, pot, two rule rows and basket.
  return (
    <Card
      className={cn(
        "md:row-span-5 md:grid md:grid-rows-subgrid relative h-full min-w-0 cursor-pointer transition-colors hover:ring-foreground/25",
        !s.enabled && "bg-muted/40",
      )}
    >
      <CardContent className="flex h-full flex-col gap-4 md:row-span-5 md:grid md:grid-rows-subgrid">
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 sm:gap-y-0 sm:gap-x-3">
          <ChainIcon chain={s.chain} size={24} className="mt-0.5 shrink-0 sm:row-span-2" />
          <div className="contents">
            <button
              type="button"
              onClick={() => actions.onOpen(s)}
              // Keep the full title available on hover.
              title={s.name}
              className={cn(OPEN_LINK, "min-w-0 line-clamp-3 text-base xl:text-lg leading-snug font-semibold after:rounded-xl sm:line-clamp-2")}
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

        <PotGlance strategy={s} />
        <StrategyRules strategy={s} className="md:row-span-2 md:grid-rows-subgrid sm:grid-cols-2" />
        <div className="flex min-w-0 flex-wrap content-start items-center justify-between gap-2 border-t border-border/60 pt-3">
          <div className="flex min-w-0 items-center gap-2">
            <TokenStack size="md" chain={s.chain} tokens={tokens} chains={tokens.map((token) => tokenChain(s, active, token))} />
            <span className="truncate text-sm font-medium">{buys}</span>
          </div>

          <StockPolicyLine strategy={s} baskets={baskets} className="flex-wrap gap-y-1" />
        </div>
      </CardContent>
    </Card>
  );
}
