import { useMemo, type CSSProperties } from "react";
import { Link } from "react-router";
import { MapPinIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/common/states";
import { useStrategies } from "@/hooks/use-strategies";
import { useWallets } from "@/hooks/use-wallets";
import { useT } from "@/lib/i18n";
import { AddressRow, LaneRow, logoColumn } from "./address-entries";
import { addressRows } from "./address-rows";
import { Widget, WidgetEmpty, WidgetLink } from "./widget-parts";

/** Where to send money: each strategy's own address and its gas, and a quiet note on addresses that invest nothing. */
export function DepositAddresses() {
  const t = useT();
  const wallets = useWallets();
  const strategies = useStrategies();
  const rows = useMemo(() => (wallets.data && strategies.data ? addressRows(wallets.data, strategies.data) : []), [wallets.data, strategies.data]);
  const error = wallets.error ?? strategies.error;

  return (
    <Widget id="home-addresses" title={t("home.addresses.title")} action={<WidgetLink to="/wallets">{t("nav.wallets")}</WidgetLink>}>
      {wallets.isPending || strategies.isPending ? (
        <div className="flex flex-col gap-3" role="status" aria-label={t("home.addresses.loading")}>
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-19 rounded-3xl" />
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
        <div className="overflow-hidden">
          <ul style={{ "--logo": `${logoColumn(rows)}px` } as CSSProperties}>
            {rows.map((row) => (row.kind === "lanes" ? <LaneRow key={row.strategy.id} row={row} /> : <AddressRow key={row.wallet.id} row={row} />))}
          </ul>
        </div>
      )}
    </Widget>
  );
}
