import { useId, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import { CHAINS, type ChainKey } from "@diversify/shared";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ChainLabel } from "@/components/common/chain-icon";
import { CHAIN_KEYS, MAINNET_KEYS } from "@/lib/chains";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const TEST_KEYS = CHAIN_KEYS.filter((k) => CHAINS[k].testnet);

/**
 * The basket's chain: the main networks as the choice in view; test networks and the simulator folded under "Test networks", open
 * only when one of them is the basket's. A saved basket's chain is fixed, so it is shown, not offered.
 */
export function BasketChainField({
  chain,
  fixed,
  included,
  onChange,
}: {
  chain: ChainKey;
  fixed: boolean;
  included: readonly ChainKey[];
  onChange: (chain: ChainKey) => void;
}) {
  const t = useT();
  const id = useId();
  const testnet = CHAINS[chain].testnet;
  // A test network chosen (by hand, or by a draft restored after the window opened) keeps the list unfolded.
  const [unfolded, setUnfolded] = useState(false);
  const showTests = unfolded || testnet;
  const otherNetworks = included.filter((key) => key !== chain);
  const summary = otherNetworks.length > 0 && (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span>{t("baskets.dialog.includedNetworks")}</span>
      {[chain, ...otherNetworks].map((key) => (
        <ChainLabel key={key} chain={key} short size={14} />
      ))}
    </div>
  );

  if (fixed)
    return (
      <fieldset aria-describedby={`${id}-fixed`} className="flex flex-col gap-2">
        <legend className="mb-1.5 text-sm font-medium">{t("baskets.dialog.baseNetwork")}</legend>
        <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <ChainLabel chain={chain} short />
          <span className="text-xs font-normal text-muted-foreground">
            · <span id={`${id}-fixed`}>{t("baskets.dialog.chainFixed")}</span>
          </span>
        </div>
        {summary}
      </fieldset>
    );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span id={`${id}-label`} className="shrink-0 text-sm font-medium max-sm:order-1">
          {t("baskets.dialog.baseNetwork")}
        </span>
        <SegmentedControl
          size="default"
          width="full"
          className="max-sm:order-3 sm:w-fit"
          aria-labelledby={`${id}-label`}
          value={testnet ? "" : chain}
          onValueChange={(value) => onChange(value as ChainKey)}
        >
          {MAINNET_KEYS.map((key) => (
            <SegmentedControlItem key={key} value={key}>
              <ChainLabel chain={key} short />
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        <button
          type="button"
          aria-expanded={showTests}
          aria-controls={`${id}-tests`}
          disabled={testnet}
          onClick={() => setUnfolded((value) => !value)}
          className="flex w-fit items-center gap-1 rounded-sm py-1 max-sm:order-2 max-sm:ml-auto text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 disabled:cursor-default disabled:hover:text-muted-foreground focus-visible:ring-ring/50"
        >
          {t("baskets.dialog.testNetworks")}
          <ChevronDownIcon className={cn("size-4 transition-transform motion-reduce:transition-none", showTests && "rotate-180")} aria-hidden="true" />
        </button>
      </div>
      {showTests && (
        <ToggleGroup
          id={`${id}-tests`}
          type="single"
          variant="outline"
          size="sm"
          spacing={1}
          className="flex-wrap"
          aria-label={t("baskets.dialog.testNetworks")}
          value={testnet ? chain : ""}
          onValueChange={(v) => v && onChange(v as ChainKey)}
        >
          {TEST_KEYS.map((k) => (
            <ToggleGroupItem key={k} value={k} className="font-normal data-[state=on]:font-medium">
              <ChainLabel chain={k} size={14} short />
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      )}
      <p className="text-xs text-muted-foreground">{t("baskets.dialog.rowNetworkHint")}</p>
      {summary}
    </div>
  );
}
