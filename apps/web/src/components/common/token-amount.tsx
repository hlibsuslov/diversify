import { CHAIN_STABLES, formatUnits, type ChainKey } from "@diversify/shared";
import { useAssetMetaState } from "@/hooks/use-tokens";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { TokenIcon, type TokenIconSize } from "./token-icon";

/** Skeleton that is valid inside running text (the shared Skeleton renders a div). */
function InlineSkeleton({ className }: { className: string }) {
  return <span aria-hidden="true" className={cn("inline-block h-3.5 animate-pulse rounded-md bg-muted align-middle", className)} />;
}

interface TokenAmountProps {
  chain: ChainKey;
  asset: string | null | undefined;
  /** Base units. */
  amount: string | null | undefined;
  maxFraction?: number;
  icon?: boolean;
  iconSize?: TokenIconSize;
  className?: string;
}

/** Base-unit amount shown in human units with the token's icon and symbol. */
export function TokenAmount({ chain, asset, amount, maxFraction = 6, icon = true, iconSize = "xs", className }: TokenAmountProps) {
  const t = useT();
  const { meta, pending } = useAssetMetaState(chain, asset);
  if (amount === null || amount === undefined || !asset) return <span className="text-muted-foreground">{"—"}</span>;
  return (
    <span className={cn("inline-flex items-center gap-1.5 align-middle tabular-nums", className)}>
      {icon && <TokenIcon chain={chain} asset={asset} symbol={meta?.symbol} size={iconSize} />}
      {meta ? (
        <span>
          {formatUnits(amount, meta.decimals, maxFraction)} <span className="text-muted-foreground">{meta.symbol}</span>
        </span>
      ) : pending ? (
        <InlineSkeleton className="w-16" />
      ) : (
        <span className="text-muted-foreground">{t("common.baseUnits", { amount })}</span>
      )}
    </span>
  );
}

/** A token's icon and symbol. */
export function AssetSymbol({
  chain,
  asset,
  icon = true,
  iconSize = "xs",
  className,
}: {
  chain: ChainKey;
  asset: string | null | undefined;
  icon?: boolean;
  iconSize?: TokenIconSize;
  className?: string;
}) {
  const { meta, pending } = useAssetMetaState(chain, asset);
  if (!asset) return <span className="text-muted-foreground">{"—"}</span>;
  // A chain's own stablecoins have a name without the catalog, too.
  const symbol = meta?.symbol ?? CHAIN_STABLES[chain].find((s) => s.address === asset)?.symbol;
  return (
    <span className={cn("inline-flex items-center gap-1.5 align-middle", className)}>
      {icon && <TokenIcon chain={chain} asset={asset} symbol={symbol} size={iconSize} />}
      {pending ? <InlineSkeleton className="w-10" /> : <span className="font-medium">{symbol ?? "token"}</span>}
    </span>
  );
}
