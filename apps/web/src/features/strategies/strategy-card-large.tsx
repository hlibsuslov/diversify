import { PencilIcon, PlayIcon } from "lucide-react";
import type { Basket, Strategy, Wallet } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { ChainIcon } from "@/components/common/chain-icon";
import { Surface } from "@/components/common/section";
import { takenAt } from "@/features/wallets/address-takes";
import { chainShortName } from "@/features/wallets/chain-names";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { GasStatus, WalletAddress } from "./address-bits";
import { BasketMix } from "./basket-mix";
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

interface Props extends CardActions {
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
export function StrategyCardLarge({ strategy: s, baskets, wallet, walletLabel, sharedWith, ...actions }: Props) {
  const t = useT();
  return (
    <Surface
      className={cn(
        "@container relative flex min-w-0 cursor-pointer flex-col gap-6 p-5 transition-colors hover:ring-foreground/25 sm:p-6",
        !s.enabled && "bg-muted/40",
      )}
    >
      <header className="flex items-start gap-3.5">
        <ChainIcon chain={s.chain} size={36} className="mt-0.5" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <button
            type="button"
            onClick={() => actions.onOpen(s)}
            className={cn(OPEN_LINK, "line-clamp-2 text-lg leading-snug font-semibold after:rounded-3xl")}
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
        <CardControls strategy={s} {...actions} />
      </header>
      <div className="grid gap-x-10 gap-y-7 border-t pt-6 @lg:grid-cols-2 @5xl:grid-cols-3">
        <BasketMix strategy={s} baskets={baskets} limit={4} />
        {/* Two columns: the pot and the deposit address share the second one. Three: each takes its own. */}
        <div className="flex min-w-0 flex-col gap-7 @5xl:contents">
          <PotGlance strategy={s} large />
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
      <footer className="relative z-10 mt-auto flex flex-wrap items-center justify-end gap-2 border-t pt-5">
        <Button variant="outline" onClick={() => actions.onOpen(s, "settings")}>
          <PencilIcon data-icon="inline-start" />
          {t("strategies.card.edit")}
        </Button>
        <Button variant="outline" disabled={(s.state.potUsd ?? 0) === 0} onClick={() => actions.onRunNow(s)}>
          <PlayIcon data-icon="inline-start" />
          {t("strategies.card.spendPot")}
        </Button>
      </footer>
    </Surface>
  );
}
