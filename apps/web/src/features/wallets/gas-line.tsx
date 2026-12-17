import { CHAINS, formatUnits, type Wallet } from "@diversify/shared";
import { Skeleton } from "@/components/ui/skeleton";
import { HelpLink } from "@/features/help/help-link";
import { useWalletGas } from "@/hooks/use-wallets";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * The coin kept for fees in the network's own unit, beside the reserve that "Low gas" is measured against, then about how many
 * swaps it pays for at today's economy fee (an estimate, rounded down; no number when the fee can't be read). The low state is
 * named once, by the card's badge; here the figure only turns red. How the figures are made is on the help page.
 */
export function GasLine({ wallet }: { wallet: Wallet }) {
  const t = useT();
  const q = useWalletGas(wallet.id, wallet.hasKey);
  if (!wallet.hasKey) return null;
  const meta = CHAINS[wallet.chain];
  if (q.isPending) return <Skeleton className="h-10 w-56 max-w-full" role="status" aria-label={t("wallets.gas.loading")} />;
  if (q.isError) return <p className="text-xs text-muted-foreground">{t("wallets.gas.unavailable")}</p>;
  const g = q.data;
  const units = (v: string) => `${formatUnits(v, meta.nativeDecimals, 5)} ${meta.nativeSymbol}`;
  return (
    <span className="flex flex-col gap-0.5">
      <span className="flex flex-wrap items-baseline justify-between gap-x-3 tabular-nums">
        <span className={cn("text-base font-semibold", g.low && "text-danger")}>{units(g.native)}</span>
        <span className="text-xs text-muted-foreground">{t("wallets.gas.reserve", { amount: units(g.reserve) })}</span>
      </span>
      <span className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
        <span className="tabular-nums">{g.runway !== null ? `≈ ${t.plural("wallets.gas.runway", g.runway)}` : t("wallets.gas.runwayUnknown")}</span>
        <HelpLink topic="gas" label="help.learnMore" className="text-xs [&>svg]:hidden" />
      </span>
    </span>
  );
}
