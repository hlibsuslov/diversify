import { CHAIN_STABLES, type ChainKey, NATIVE, normalizeAsset } from "@diversify/shared";
import { AssetSymbol } from "@/components/common/token-amount";
import { useT } from "@/lib/i18n";

/**
 * The tokens to send here for buys and the coin that pays the fees, as icons with their symbols, from the strategy's own payment
 * assets: a strategy that pays with USDC never shows USDT. `assets` are those of the first chain; one address on several chains takes the same
 * coins on each, and each has its own fee coin.
 */
export function SupportedAssets({ chains, assets }: { chains: readonly [ChainKey, ...ChainKey[]]; assets: readonly string[] }) {
  const t = useT();
  const [chain] = chains;
  const any = assets.includes("*");
  const nativeBuys = assets.includes(NATIVE);
  const stables = new Set(CHAIN_STABLES[chain].map((s) => s.address));
  // Stablecoins first, then the other tokens the strategy takes, as listed.
  const tokens = [...new Set(assets.filter((a) => a !== "*" && a !== NATIVE).map((a) => normalizeAsset(chain, a)))].sort(
    (a, b) => Number(stables.has(b)) - Number(stables.has(a)),
  );
  const shown = tokens.slice(0, 4);
  const chip = "inline-flex items-center rounded-full border bg-background py-0.5 pr-2.5 pl-1 text-sm font-medium";
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2 text-sm">
      <dt className="text-muted-foreground">{t("strategies.deposit.forBuys")}</dt>
      <dd className="flex flex-wrap items-center gap-1.5">
        {any ? (
          <span className="font-medium">{t("strategies.deposit.anyToken")}</span>
        ) : (
          <>
            {shown.map((a) => (
              <span key={a} className={chip}>
                <AssetSymbol chain={chain} asset={a} iconSize="sm" className="gap-1.5" />
              </span>
            ))}
            {tokens.length > shown.length && (
              <span className="text-xs text-muted-foreground">{t.plural("strategies.words.otherTokens", tokens.length - shown.length)}</span>
            )}
          </>
        )}
        {nativeBuys && (
          <span className={chip}>
            <AssetSymbol chain={chain} asset={NATIVE} iconSize="sm" className="gap-1.5" />
          </span>
        )}
      </dd>
      {!nativeBuys && (
        <>
          <dt className="text-muted-foreground">{t("strategies.deposit.forFees")}</dt>
          <dd className="flex flex-wrap items-center gap-1.5">
            {chains.map((c) => (
              <span key={c} className={chip}>
                <AssetSymbol chain={c} asset={NATIVE} iconSize="sm" className="gap-1.5" />
              </span>
            ))}
          </dd>
        </>
      )}
    </dl>
  );
}
