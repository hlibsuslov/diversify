import { FuelIcon } from "lucide-react";
import { CHAINS, formatUnits, type Wallet } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Hint } from "@/components/common/hint";
import { useWalletGas } from "@/hooks/use-wallets";
import { useT } from "@/lib/i18n";

/** "Gas: 0.004 BNB, about 310 swaps at economy" plus a warning when the wallet is nearly out. */
export function GasLine({ wallet }: { wallet: Wallet }) {
  const t = useT();
  const q = useWalletGas(wallet.id, wallet.hasKey);
  if (!wallet.hasKey) return null;
  const meta = CHAINS[wallet.chain];
  if (q.isPending) return <Skeleton className="h-5 w-56" role="status" aria-label={t("wallets.gas.loading")} />;
  if (q.isError) return <p className="text-xs text-muted-foreground">{t("wallets.gas.unavailable")}</p>;
  const g = q.data;
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <span className="inline-flex items-start gap-1.5">
        <FuelIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <span>
          <Hint term="gasReserve">{t("wallets.gas.gas")}</Hint>:{" "}
          <span className="tabular-nums text-foreground">
            {formatUnits(g.native, meta.nativeDecimals, 5)} {meta.nativeSymbol}
          </span>
          {g.runway !== null && (
            <>
              {" "}
              &asymp; <span className="tabular-nums">{t.plural("wallets.gas.runway", g.runway)}</span>
            </>
          )}
        </span>
      </span>
      {g.low && <Badge variant="danger">{t("home.lowGas.title")}</Badge>}
    </p>
  );
}
