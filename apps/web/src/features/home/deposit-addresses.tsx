import { useMemo } from "react";
import { Link } from "react-router";
import { ArrowRightIcon, CircleDashedIcon, PauseCircleIcon, MapPinIcon, PlusIcon } from "lucide-react";
import { CHAINS, type Strategy, type Wallet } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ChainIcon } from "@/components/common/chain-icon";
import { SectionHead, Surface } from "@/components/common/section";
import { WidgetEmpty } from "./widget-parts";
import { ErrorState } from "@/components/common/states";
import { GasStatus, WalletAddress } from "@/features/strategies/address-bits";
import { PayHint } from "@/features/strategies/pay-hint";
import { chainShortName } from "@/features/wallets/chain-names";
import { usesWallet } from "@/features/wallets/wallet-groups";
import { useStrategies } from "@/hooks/use-strategies";
import { useWallets } from "@/hooks/use-wallets";
import { ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

interface Row {
  wallet: Wallet;
  strategies: Strategy[];
}

/** Every address that takes deposits, with the strategies it feeds. Addresses that feed nothing go last. */
function addressRows(wallets: Wallet[], strategies: Strategy[]): Row[] {
  const order = (w: Wallet) => ORDERED_CHAIN_KEYS.indexOf(w.chain);
  return wallets
    .filter((w) => w.role === "deposit" && w.enabled && CHAINS[w.chain].kind !== "mock")
    .map((wallet) => ({ wallet, strategies: strategies.filter((s) => usesWallet(s, wallet.id)) }))
    .sort((a, b) => Number(a.strategies.length === 0) - Number(b.strategies.length === 0) || order(a.wallet) - order(b.wallet));
}

function AddressRow({ row }: { row: Row }) {
  const t = useT();
  const { wallet, strategies } = row;
  const running = strategies.some((s) => s.enabled);
  const alone = strategies.length === 1 ? strategies[0] : undefined;
  const name = alone?.name ?? wallet.label;
  const chainName = chainShortName(wallet.chain);

  // An address nothing uses is a choice, not a fault (the owner may not want to invest on that network): it gets a
  // muted line and no gas warning. Gas only matters where a running strategy spends it.
  const idle = strategies.length === 0 ? "none" : !running ? "paused" : null;
  const IdleIcon = idle === "paused" ? PauseCircleIcon : CircleDashedIcon;
  // Two lines on a wide row (name and address, then what it feeds and its gas); stacked in a narrow column.
  return (
    <li
      className={cn(
        "grid grid-cols-[2rem_minmax(0,1fr)] gap-x-3.5 gap-y-1.5 px-5 py-4 sm:px-6 @2xl:grid-cols-[2rem_minmax(0,1fr)_auto] @2xl:gap-x-4",
        idle && "bg-muted/30",
      )}
    >
      <ChainIcon chain={wallet.chain} size={32} className="row-span-2 mt-0.5" />
      <p className="col-start-2 text-base font-semibold @2xl:row-start-1" title={name}>
        {name}
      </p>
      <div className="col-start-2 flex flex-col items-start gap-1 @2xl:row-start-2">
        {idle ? (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <IdleIcon className="size-4 shrink-0" aria-hidden="true" />
              <span className="sr-only">{chainName}: </span>
              {t(idle === "none" ? "home.addresses.unassigned" : "home.addresses.paused")}
            </span>
            {idle === "none" && (
              <Link
                to="/strategies?new=1"
                className="rounded-sm font-medium underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                {t("home.addresses.createStrategy")}
              </Link>
            )}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            {chainName}
            {strategies.length > 1 && <> · {t.plural("home.addresses.shared", strategies.length)}</>}
          </p>
        )}
      </div>
      <WalletAddress
        wallet={wallet}
        name={name}
        note={
          idle ? (
            <p className="text-center text-sm text-muted-foreground">{t(idle === "none" ? "home.addresses.unusedNote" : "home.addresses.pausedNote")}</p>
          ) : alone && alone.walletId === wallet.id ? (
            // A lane wallet credits only stablecoins: the strategy's own pay-with list is for its deposit wallet.
            <PayHint chain={wallet.chain} assets={alone.triggerAssets} className="text-center" />
          ) : undefined
        }
        className="col-start-2 -ml-1.5 self-start @2xl:col-start-3 @2xl:row-start-1 @2xl:ml-0 @2xl:justify-self-end"
      />
      {!idle && (
        <GasStatus
          wallet={wallet}
          className="col-start-2 justify-self-start @2xl:col-start-3 @2xl:row-start-2 @2xl:max-w-80 @2xl:items-end @2xl:justify-self-end @2xl:text-right"
          alignEnd
          compact
        />
      )}
    </li>
  );
}

/** Where to send money: each strategy's own address and its gas, and a quiet note on addresses that invest nothing. */
export function DepositAddresses() {
  const t = useT();
  const wallets = useWallets();
  const strategies = useStrategies();
  const rows = useMemo(() => (wallets.data && strategies.data ? addressRows(wallets.data, strategies.data) : []), [wallets.data, strategies.data]);
  const error = wallets.error ?? strategies.error;

  return (
    <section aria-labelledby="home-addresses" className="@container flex min-w-0 flex-col gap-4">
      <SectionHead
        id="home-addresses"
        title={t("home.addresses.title")}
        action={
          <Button asChild variant="ghost" size="lg">
            <Link to="/wallets">
              {t("nav.wallets")} <ArrowRightIcon data-icon="inline-end" />
            </Link>
          </Button>
        }
      />
      {wallets.isPending || strategies.isPending ? (
        <div className="flex flex-col gap-3" role="status" aria-label={t("home.addresses.loading")}>
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-20 rounded-3xl" />
          ))}
        </div>
      ) : error ? (
        <ErrorState
          error={error}
          onRetry={() => {
            void wallets.refetch();
            void strategies.refetch();
          }}
          className="rounded-3xl"
        />
      ) : rows.length === 0 ? (
        <WidgetEmpty
          icon={MapPinIcon}
          title={t("home.addresses.none")}
          description={t("home.addresses.noneDesc")}
          action={
            <Button asChild size="lg">
              <Link to="/strategies?new=1">
                <PlusIcon data-icon="inline-start" />
                {t("home.addresses.createStrategy")}
              </Link>
            </Button>
          }
        />
      ) : (
        <Surface className="overflow-hidden">
          <ul className="divide-y divide-border/70">
            {rows.map((row) => (
              <AddressRow key={row.wallet.id} row={row} />
            ))}
          </ul>
        </Surface>
      )}
    </section>
  );
}
