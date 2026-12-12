import type { ChainKey } from "@diversify/shared";
import { useTokensByAddress } from "@/hooks/use-tokens";
import { cn } from "@/lib/utils";
import { TokenIcon, type TokenIconSize } from "./token-icon";

const LOOK: Record<TokenIconSize, { overlap: string; chip: string }> = {
  xs: { overlap: "-space-x-1", chip: "size-4 text-[8px]" },
  sm: { overlap: "-space-x-1.5", chip: "size-5 text-[9px]" },
  md: { overlap: "-space-x-2", chip: "size-6 text-[10px]" },
  lg: { overlap: "-space-x-2.5", chip: "size-8 text-xs" },
  xl: { overlap: "-space-x-3", chip: "size-10 text-sm" },
};

/** Overlapping icons for a basket's tokens, capped with a "+N" chip. */
export function TokenStack({
  chain,
  tokens,
  max = 4,
  size = "sm",
  className,
}: {
  chain: ChainKey;
  tokens: string[];
  max?: number;
  size?: TokenIconSize;
  className?: string;
}) {
  const shown = tokens.slice(0, max);
  // The symbol lets an icon fall back to the token's mark or its initials when there is no logo.
  const known = useTokensByAddress(chain, shown);
  const symbolOf = (address: string) => known.find((k) => k.address.toLowerCase() === address.toLowerCase())?.symbol ?? null;
  const rest = tokens.length - shown.length;
  const look = LOOK[size];
  return (
    <span className={cn("inline-flex items-center", look.overlap, className)} aria-hidden="true">
      {shown.map((t) => (
        <TokenIcon key={t} chain={chain} asset={t} symbol={symbolOf(t)} size={size} className="border-2 border-card" />
      ))}
      {rest > 0 && (
        <span
          className={cn(
            "z-10 inline-flex items-center justify-center rounded-full border-2 border-card bg-muted font-semibold text-muted-foreground",
            look.chip,
          )}
        >
          +{rest}
        </span>
      )}
    </span>
  );
}
