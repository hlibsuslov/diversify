import { useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import type { ChainKey, Token } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { useAssetMeta } from "@/hooks/use-tokens";
import { shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AssetPicker } from "./asset-picker";
import { TokenIcon } from "./token-icon";
import type { PickerTokenRef } from "./token-picker-model";

interface TokenPickerProps {
  chain: ChainKey | undefined;
  /** Token address / mint, or "native". */
  value: string | null;
  onChange: (asset: string) => void;
  /** A basket item can move to a different network when the owner picks a new token. */
  onPickRef?: (token: PickerTokenRef) => void;
  /** Offer the chain's coin itself ("native"), as for a send or a deposit. */
  allowNative?: boolean;
  /** Offer the chain's coin as its wrapped token (a basket holds BNB as WBNB). */
  wrappedCoin?: boolean;
  /** Keep the list to crypto or to tokenized stocks. */
  assetClass?: Token["assetClass"];
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  invalid?: boolean;
  className?: string;
}

/**
 * A field that holds one token. It shows the token and opens the app's one token picker (AssetPicker) to change it,
 * so choosing one token looks and works like choosing several for a basket.
 */
export function TokenPicker({
  chain,
  value,
  onChange,
  onPickRef,
  allowNative = false,
  wrappedCoin = false,
  assetClass,
  placeholder,
  disabled,
  id,
  invalid,
  className,
}: TokenPickerProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const selected = useAssetMeta(chain ?? "mock", chain ? value : null);
  return (
    <>
      <Button
        id={id}
        type="button"
        variant="outline"
        role="combobox"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-invalid={invalid || undefined}
        disabled={disabled || !chain}
        onClick={() => setOpen(true)}
        className={cn("w-full justify-between gap-2 px-2.5 font-normal", className)}
      >
        {value && selected && chain ? (
          <span className="flex min-w-0 items-center gap-2">
            <TokenIcon chain={chain} asset={value} symbol={selected.symbol} size="sm" />
            <span className="font-medium">{selected.symbol}</span>
            {!selected.isNative && selected.name !== selected.symbol && (
              <span data-slot="token-name" className="truncate text-xs text-muted-foreground">
                {selected.name}
              </span>
            )}
          </span>
        ) : value ? (
          <span className="truncate font-mono text-xs">{shortMiddle(value, 6, 4)}</span>
        ) : (
          <span className="truncate text-muted-foreground">{chain ? (placeholder ?? t("pickers.selectToken")) : t("pickers.pickWalletFirst")}</span>
        )}
        <ChevronDownIcon className="shrink-0 opacity-60" />
      </Button>
      {chain && (
        <AssetPicker
          open={open}
          onOpenChange={setOpen}
          chain={chain}
          title={placeholder ?? t("pickers.chooseToken")}
          assetClass={assetClass}
          coin={allowNative ? "native" : wrappedCoin ? "wrapped" : undefined}
          selection={{ mode: "single", value, onPick: onChange, ...(onPickRef && { onPickRef }) }}
        />
      )}
    </>
  );
}
