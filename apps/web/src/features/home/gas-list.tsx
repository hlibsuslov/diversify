import { useMemo } from "react";
import { FuelIcon } from "lucide-react";
import type { Strategy, Wallet } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { ErrorState } from "@/components/common/states";
import { GasStatus } from "@/features/strategies/address-bits";
import { useStrategies } from "@/hooks/use-strategies";
import { useWallets } from "@/hooks/use-wallets";
import { ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useT } from "@/lib/i18n";
import { Widget, WidgetEmpty, WidgetLink, WidgetLoading } from "./widget-parts";

interface Row {
  wallet: Wallet;
  name: string;
}

/** Only addresses a running strategy spends from: gas on any other address is nobody's worry. */
function gasRows(wallets: Wallet[], strategies: Strategy[]): Row[] {
  const order = (w: Wallet) => ORDERED_CHAIN_KEYS.indexOf(w.chain);
  return wallets
    .filter((w) => w.hasKey && w.enabled)
    .flatMap((wallet) => {
      const own = strategies.filter((s) => s.walletId === wallet.id);
      const only = own.length === 1 ? own[0] : undefined;
      return own.some((s) => s.enabled) ? [{ wallet, name: only?.name ?? wallet.label }] : [];
    })
    .sort((a, b) => order(a.wallet) - order(b.wallet));
}

/** Native coin left on each address that pays for running strategies, and how many swaps it covers. */
export function GasList() {
  const t = useT();
  const wallets = useWallets();
  const strategies = useStrategies();
  const rows = useMemo(() => (wallets.data && strategies.data ? gasRows(wallets.data, strategies.data) : []), [wallets.data, strategies.data]);
  const error = wallets.error ?? strategies.error;

  return (
    <Widget id="home-w-gas" title={t("home.widget.gas.name")} action={<WidgetLink to="/wallets">{t("nav.wallets")}</WidgetLink>}>
      {wallets.isPending || strategies.isPending ? (
        <WidgetLoading label={t("home.gasList.loading")} rows={2} />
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
        <WidgetEmpty icon={FuelIcon} title={t("home.gasList.emptyTitle")} description={t("home.gasList.emptyDesc")} />
      ) : (
        <div className="overflow-hidden">
          <ul className="grid grid-cols-1 @5xl:grid-cols-2">
            {rows.map(({ wallet, name }) => (
              <li
                key={wallet.id}
                className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-start gap-x-3 gap-y-1 px-4 py-2.5 @md:grid-cols-[1.5rem_minmax(0,1fr)_auto] @md:items-center @md:px-5"
              >
                <ChainIcon chain={wallet.chain} size={24} />
                <p className="wrap-anywhere text-[15px] font-semibold" title={name}>
                  {name}
                </p>
                <GasStatus wallet={wallet} className="col-start-2 @md:col-start-3 @md:max-w-60 @md:items-end" compact />
              </li>
            ))}
          </ul>
        </div>
      )}
    </Widget>
  );
}
