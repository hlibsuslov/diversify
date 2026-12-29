import { TokenStack } from "@/components/common/token-stack";
import { useNextSplit } from "@/hooks/use-strategies";
import { Skeleton } from "@/components/ui/skeleton";
import { SplitRows } from "./split-rows";
import { PencilIcon, PlayIcon } from "lucide-react";
import { CASH, type Basket, type Strategy, type Wallet } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { ChainIcon } from "@/components/common/chain-icon";
import { Surface } from "@/components/common/section";
import { takenAt } from "@/features/wallets/address-takes";
import { chainShortName } from "@/features/wallets/chain-names";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { GasStatus, WalletAddress } from "./address-bits";
import { activeBasketOf, BasketMix, tokenChain } from "./basket-mix";
import { LastBuys } from "./last-buys";
import { CardControls, OPEN_LINK, type CardActions } from "./strategy-card-parts";
import { PotGlance, StrategyRules } from "./strategy-glance";
import { StockPolicyLine } from "./stock-policy-line";
import { StatusPill } from "./strategy-state";
import { Heading } from "./strategy-ui";

/** Where deposits go and how much gas that address has. */
function DepositBlock({
  strategy: s,
  wallet,
  walletLabel,
  sharedWith,
}: {
  strategy: Strategy;
  wallet: Wallet | undefined;
  walletLabel: string;
  sharedWith: number;
}) {
  const t = useT();
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Heading>{t("strategies.deposit.title")}</Heading>
      {wallet ? (
        <>
          <WalletAddress wallet={wallet} name={s.name} assets={takenAt(wallet, [s]).assets} className="relative z-10 -ml-1.5 self-start" />
          <GasStatus wallet={wallet} />
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{walletLabel}</p>
      )}
      {sharedWith > 0 && <p className="text-sm text-muted-foreground">{t.plural("strategies.cards.sharedWith", sharedWith)}</p>}
    </div>
  );
}

function PurchasePlan({ strategy, baskets }: Pick<Props, "strategy" | "baskets">) {
  const t = useT();
  const split = useNextSplit(strategy.id);
  const preview = split.data;
  const basket = baskets.find((b) => b.id === preview?.basketId) ?? activeBasketOf(strategy, baskets);
  const tokens = basket?.items.map((i) => i.token).filter((token) => token !== CASH) ?? [];
  if (split.isPending) return <Skeleton className="h-40" />;
  if (!preview?.rows.some((row) => row.nextShareBps > 0)) return <BasketMix strategy={strategy} baskets={baskets} limit={5} summarizeEven={false} />;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-2">
        <Heading>{t("strategies.overview.nextBuy")}</Heading>
        {basket && (
          <div className="flex items-center gap-2 text-sm font-medium wrap-anywhere">
            {tokens.length > 0 && (
              <TokenStack size="md" chain={strategy.chain} tokens={tokens} chains={tokens.map((token) => tokenChain(strategy, basket, token))} />
            )}
            <span>
              {strategy.allocation.mode === "basket"
                ? basket.name
                : t("strategies.card.rotationNow", { count: strategy.allocation.basketIds.length, name: basket.name })}
            </span>
          </div>
        )}
        {strategy.allocation.mode === "rotation" && (
          <span className="text-xs text-muted-foreground">{t(`strategies.switchesEvery.${strategy.allocation.period}`)}</span>
        )}
      </div>
      <SplitRows key={preview.basketId} strategy={strategy} basket={basket} preview={preview} />
    </div>
  );
}

interface Props extends CardActions {
  solo: boolean;
  strategy: Strategy;
  baskets: Basket[];
  wallet: Wallet | undefined;
  walletLabel: string;
  /** Other strategies that deposit into the same address. */
  sharedWith: number;
}

/**
 * A strategy told in full, for a short list: what it buys, when, how full the pot is, where deposits go and what
 * happened last. The whole card opens the strategy; the switch, menu, address, copy and the two quick actions stay
 * their own controls.
 */
export function StrategyCardLarge({ solo, strategy: s, baskets, wallet, walletLabel, sharedWith, ...actions }: Props) {
  const t = useT();
  const buttons = (
    <div className={cn("relative z-10 flex flex-wrap items-center gap-2", solo ? "mr-auto @2xl:mr-0" : "mt-auto justify-end border-t pt-5")}>
      <Button size={solo ? "sm" : "default"} title={t("strategies.card.edit")} variant="outline" onClick={() => actions.onOpen(s, "settings")}>
        <PencilIcon data-icon="inline-start" />
        <span className={solo ? "@max-sm:sr-only" : undefined}>{t("strategies.card.edit")}</span>
      </Button>
      <Button
        size={solo ? "sm" : "default"}
        title={t("strategies.card.spendPot")}
        variant="outline"
        disabled={(s.state.potUsd ?? 0) === 0}
        onClick={() => actions.onRunNow(s)}
      >
        <PlayIcon data-icon="inline-start" />
        <span className={solo ? "@max-sm:sr-only" : undefined}>{t("strategies.card.spendPot")}</span>
      </Button>
    </div>
  );
  return (
    <Surface
      className={cn(
        "@container relative flex min-w-0 cursor-pointer flex-col gap-6 p-5 transition-colors hover:ring-foreground/25 sm:p-6",
        !s.enabled && "bg-muted/40",
      )}
    >
      <header className={cn("flex items-start gap-3.5", solo && "flex-wrap items-center")}>
        <ChainIcon chain={s.chain} size={36} className="mt-0.5" />
        <div className={cn("flex min-w-0 flex-1 flex-col gap-0.5", solo && "@max-2xl:basis-[calc(100%-3.25rem)]")}>
          <button
            type="button"
            onClick={() => actions.onOpen(s)}
            className={cn(OPEN_LINK, "line-clamp-2 text-lg leading-snug font-semibold after:rounded-3xl", solo && "wrap-anywhere @max-sm:text-base")}
          >
            {s.name}
          </button>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
            <span className="max-w-full truncate">
              {chainShortName(s.chain)} · {walletLabel}
            </span>
            <StatusPill strategy={s} />
          </p>
        </div>
        {solo && buttons}
        <CardControls strategy={s} {...actions} />
      </header>
      {solo ? (
        <>
          <div className="grid gap-x-10 gap-y-6 [&_h3]:font-semibold [&_h3]:text-foreground @2xl:grid-cols-2 @5xl:grid-cols-3">
            <div className="flex min-w-0 flex-col gap-5">
              <PotGlance strategy={s} variant="large" />
              <DepositBlock strategy={s} wallet={wallet} walletLabel={walletLabel} sharedWith={sharedWith} />
            </div>
            <div className="flex min-w-0 flex-col gap-3">
              {s.enabled ? <PurchasePlan strategy={s} baskets={baskets} /> : <BasketMix strategy={s} baskets={baskets} summarizeEven={false} />}
              <StockPolicyLine strategy={s} baskets={baskets} />
            </div>
            <LastBuys strategy={s} showBatch className="@2xl:col-span-2 @5xl:col-span-1" />
          </div>
          <StrategyRules strategy={s} className="rounded-xl bg-muted/55 p-4 @4xl:grid-cols-4" />
        </>
      ) : (
        <div className="grid gap-x-10 gap-y-7 border-t pt-6 @lg:grid-cols-2 @5xl:grid-cols-3">
          <BasketMix strategy={s} baskets={baskets} limit={4} />
          {/* Two columns: the pot and the deposit address share the second one. Three: each takes its own. */}
          <div className="flex min-w-0 flex-col gap-7 @5xl:contents">
            <PotGlance strategy={s} variant="large" />
            <DepositBlock strategy={s} wallet={wallet} walletLabel={walletLabel} sharedWith={sharedWith} />
          </div>
          <StrategyRules strategy={s} className="@lg:col-span-2 @5xl:col-span-3 @5xl:grid-cols-4 @5xl:border-t @5xl:pt-6" />
          <StockPolicyLine strategy={s} baskets={baskets} className="@lg:col-span-2 @5xl:col-span-3" />
          <LastBuys
            strategy={s}
            className="@lg:col-span-2 @5xl:col-span-3 @5xl:border-t @5xl:pt-6"
            listClassName="@lg:grid @lg:grid-cols-2 @lg:gap-x-10 @5xl:grid-cols-3"
            skeletonClassName="@lg:grid @lg:grid-cols-2 @5xl:grid-cols-3"
          />
        </div>
      )}
      {!solo && buttons}
    </Surface>
  );
}
