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

  return (
    <Card className={cn("@container relative h-full min-w-0 cursor-pointer transition-colors hover:ring-foreground/25", !s.enabled && "bg-muted/40")}>
      <CardContent className="flex h-full flex-col gap-4">
        <div className="flex items-start gap-3">
          <ChainIcon chain={s.chain} size={24} className="mt-0.5" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <button
              type="button"
              onClick={() => actions.onOpen(s)}
              // One line from md, so every card's rules start at the same height in a row; the full name is in the tooltip.
              title={s.name}
              className={cn(OPEN_LINK, "line-clamp-2 text-base leading-snug font-semibold after:rounded-xl md:line-clamp-1")}
            >
              {s.name}
            </button>
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
              <span className="max-w-full truncate">{walletLabel}</span>
              <StatusPill strategy={s} />
            </span>
          </div>
          <CardControls strategy={s} {...actions} />
        </div>

        <div className="flex items-center gap-3 rounded-lg bg-muted/50 px-3 py-2.5">
          <TokenStack chain={s.chain} tokens={tokens} chains={tokens.map((token) => tokenChain(s, active, token))} />
          <span className="truncate text-sm font-medium">{buys}</span>
        </div>

        <StrategyRules strategy={s} />
        <StockPolicyLine strategy={s} baskets={baskets} />

        <div className="mt-auto">
          <PotGlance strategy={s} />
        </div>
      </CardContent>
    </Card>
  );
}
