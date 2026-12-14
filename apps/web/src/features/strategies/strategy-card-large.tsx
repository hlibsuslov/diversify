import { ClockIcon, PencilIcon, PlayIcon } from "lucide-react";
import type { Basket, Strategy, Wallet } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { ChainIcon } from "@/components/common/chain-icon";
import { CopyButton } from "@/components/common/copy-button";
import { Surface } from "@/components/common/section";
import { chainShortName } from "@/features/wallets/chain-names";
import { useAddressBook } from "@/hooks/use-address-book";
import { formatPct, formatUsd, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { GasStatus, WalletAddress } from "./address-bits";
import { BasketMix } from "./basket-mix";
import { LastBuys } from "./last-buys";
import { CardControls, nextBuyText, OPEN_LINK, type CardActions } from "./strategy-card-parts";
import { idleLabel, potTarget, StatusPill } from "./strategy-state";
import { Heading } from "./strategy-ui";
import { scheduleWords, sourceWords } from "./strategy-words";

/** The pot, what it waits for, and the rules that decide when it is spent. */
function PotAndRules({ strategy: s }: { strategy: Strategy }) {
  const t = useT();
  const target = potTarget(s);
  const pot = s.state.potUsd ?? 0;
  const next = s.enabled ? nextBuyText(s, t) : t(idleLabel(s));
  const feeLevel = t(`strategies.fee.${s.feeLevel}`);
  const feeLimit = formatPct(s.maxFeePct, { digits: Number.isInteger(s.maxFeePct) ? 0 : 1 });
  return (
    <div className="@container flex min-w-0 flex-col gap-6">
      <div className="flex flex-col gap-2.5">
        <Heading>{t("strategies.status.pot")}</Heading>
        <p className="text-3xl leading-none font-semibold tracking-tight tabular-nums">
          {formatUsd(pot)}
          {target !== null && (
            <span className="ml-2 text-sm font-normal tracking-normal text-muted-foreground">
              {t("strategies.status.ofTarget", { target: formatUsd(target) })}
            </span>
          )}
        </p>
        {target !== null && (
          <Progress
            value={Math.min(100, (pot / Math.max(target, 0.01)) * 100)}
            aria-label={t("strategies.status.potProgress", { pot: formatUsd(pot), target: formatUsd(target) })}
          />
        )}
        {next && (
          <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <ClockIcon className="size-4 shrink-0" aria-hidden="true" />
            {next}
          </p>
        )}
        {s.enabled && s.state.waitingReason && <p className="text-sm text-info">{s.state.waitingReason}</p>}
      </div>
      <div className="flex flex-col gap-2.5">
        <Heading>{t("strategies.timing.label")}</Heading>
        {/* Labels sit beside the values when this column is wide enough, above them when it is narrow. */}
        <dl className="flex flex-col gap-2.5 text-sm @sm:grid @sm:grid-cols-[5.5rem_minmax(0,1fr)] @sm:gap-x-3 @sm:gap-y-1.5">
          {[
            [t("strategies.cards.schedule"), scheduleWords(s.schedule)],
            [t("strategies.source.title"), sourceWords(s)],
            [t("strategies.fee.label"), t("strategies.cards.feeValue", { level: feeLevel, pct: feeLimit })],
          ].map(([label, value]) => (
            <div key={label} className="flex flex-col @sm:contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

/** Where deposits go, how much gas that address has, and where the bought tokens end up. */
function AddressAndDestination({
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
  const book = useAddressBook();
  const dest = s.destination;
  const saved = dest.mode === "forward" ? book.data?.find((a) => a.address.toLowerCase() === dest.address.toLowerCase()) : undefined;
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Heading>{t("strategies.deposit.title")}</Heading>
        {wallet ? (
          <>
            <WalletAddress wallet={wallet} name={s.name} className="relative z-10 -ml-1.5 self-start" />
            <GasStatus wallet={wallet} />
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{walletLabel}</p>
        )}
        {sharedWith > 0 && <p className="text-sm text-muted-foreground">{t.plural("strategies.cards.sharedWith", sharedWith)}</p>}
      </div>
      <div className="flex flex-col gap-2">
        <Heading>{t("strategies.destination.title")}</Heading>
        {dest.mode === "hold" ? (
          <p className="text-sm">{t("strategies.destination.hold")}</p>
        ) : (
          <div className="flex min-w-0 flex-col gap-0.5 text-sm">
            <p className="truncate">
              {t("strategies.destination.sendTo")} <span className="font-medium">{saved?.label ?? shortMiddle(dest.address, 6, 5)}</span>
            </p>
            {saved && (
              <p className="relative z-10 flex items-center gap-0.5 self-start font-mono text-xs text-muted-foreground">
                {shortMiddle(dest.address, 6, 5)}
                <CopyButton value={dest.address} label={t("explorer.copyAddress")} />
              </p>
            )}
            <p className="text-xs text-muted-foreground">{t(`strategies.destination.delivery.summary.${dest.delivery}`)}</p>
          </div>
        )}
      </div>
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
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <span className="truncate">
              {chainShortName(s.chain)} · {walletLabel}
            </span>
            <StatusPill strategy={s} />
          </p>
        </div>
        <CardControls strategy={s} {...actions} />
      </header>
      <div className="grid gap-x-10 gap-y-7 border-t pt-6 @xl:grid-cols-2 @5xl:grid-cols-3">
        <BasketMix strategy={s} baskets={baskets} />
        <PotAndRules strategy={s} />
        <AddressAndDestination strategy={s} wallet={wallet} walletLabel={walletLabel} sharedWith={sharedWith} />
        <LastBuys
          strategy={s}
          className="@5xl:col-span-3 @5xl:border-t @5xl:pt-6"
          listClassName="@5xl:grid @5xl:grid-cols-3 @5xl:gap-x-10"
          skeletonClassName="@5xl:grid @5xl:grid-cols-3"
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
