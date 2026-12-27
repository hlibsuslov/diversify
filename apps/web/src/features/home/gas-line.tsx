import { useState } from "react";
import { FuelIcon } from "lucide-react";
import { CHAINS, formatUnits, type GasStatus, type Wallet } from "@diversify/shared";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { chainShortName } from "@/features/wallets/chain-names";
import { useWalletGas } from "@/hooks/use-wallets";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type GasLevel = "ok" | "low" | "critical";

export function gasLevel(gas: Pick<GasStatus, "native" | "runway" | "low">): GasLevel {
  if (gas.runway === 0 || BigInt(gas.native) === 0n) return "critical";
  return gas.low ? "low" : "ok";
}

export const GAS_TONE: Record<GasLevel, string> = { ok: "text-muted-foreground", low: "text-warning", critical: "text-danger" };

/**
 * The fee coin of one address as a quiet line: the swaps it still pays for, with a fuel mark once it runs short. The balance and
 * what to do are in a tooltip on a real button, so tap and keyboard reach them. `symbol` names the coin where one address has several.
 */
export function GasLine({ wallet, symbol }: { wallet: Wallet; symbol?: boolean }) {
  const t = useT();
  const q = useWalletGas(wallet.id, wallet.hasKey);
  const [open, setOpen] = useState(false);
  if (!wallet.hasKey) return null;
  const meta = CHAINS[wallet.chain];
  const coin = symbol ? `${meta.nativeSymbol} ` : "";
  const line = "flex h-[18px] min-w-0 items-center gap-1 text-xs whitespace-nowrap tabular-nums";
  if (q.isPending) {
    return (
      <span className={line} role="status" aria-label={t("wallets.gas.loading")}>
        <Skeleton className="h-3 w-20" />
      </span>
    );
  }
  if (q.isError) {
    return (
      <span className={cn(line, "text-muted-foreground")}>
        {coin}
        {t("home.addresses.gasUnavailable")}
      </span>
    );
  }
  const g = q.data;
  const level = gasLevel(g);
  const balance = `${formatUnits(g.native, meta.nativeDecimals, 4)} ${meta.nativeSymbol}`;
  const guidance = level === "ok" ? null : t("home.addresses.lowGas", { symbol: meta.nativeSymbol });
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-slot="gas-line"
          // A tap has no hover: keep the press from closing what it is meant to open.
          onPointerDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.preventDefault();
            setOpen(true);
          }}
          className={cn(
            line,
            "relative rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:top-0 pointer-coarse:after:-bottom-[26px]",
            GAS_TONE[level],
          )}
        >
          {level !== "ok" && <FuelIcon className="size-3.5 shrink-0" aria-hidden="true" />}
          <span className="sr-only">
            {t("home.gas.title")} {chainShortName(wallet.chain)}:
          </span>
          {coin}
          {g.runway === null ? balance : t.plural("home.gas.swaps", g.runway)}
          {guidance && <span className="sr-only">{guidance}</span>}
        </button>
      </TooltipTrigger>
      <TooltipContent collisionPadding={8} className="flex-col items-start gap-0.5 tabular-nums">
        <span className="font-medium">{t("home.addresses.gasBalance")}</span>
        <span>{balance}</span>
        {g.runway !== null && <span>{t.plural("home.addresses.swapsLeft", g.runway)}</span>}
        <span>{chainShortName(wallet.chain)}</span>
        {guidance && <span>{guidance}</span>}
      </TooltipContent>
    </Tooltip>
  );
}
