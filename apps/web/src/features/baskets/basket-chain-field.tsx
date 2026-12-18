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
export function BasketChainField({ chain, fixed, onChange }: { chain: ChainKey; fixed: boolean; onChange: (chain: ChainKey) => void }) {
  const t = useT();
  const id = useId();
  const testnet = CHAINS[chain].testnet;
  // A test network chosen (by hand, or by a draft restored after the window opened) keeps the list unfolded.
  const [unfolded, setUnfolded] = useState(false);
  const showTests = unfolded || testnet;
  const label = (
    <span id={`${id}-label`} className="text-xs text-muted-foreground">
      {t("baskets.dialog.chain")}
    </span>
  );

  if (fixed)
    return (
      <fieldset aria-describedby={`${id}-fixed`} className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-xs text-muted-foreground">{t("baskets.dialog.chain")}</legend>
        <div className="flex items-center gap-2 text-sm font-medium">
          <ChainLabel chain={chain} short />
          <span className="text-xs font-normal text-muted-foreground">
            · <span id={`${id}-fixed`}>{t("baskets.dialog.chainFixed")}</span>
          </span>
        </div>
      </fieldset>
    );

  return (
    <div className="flex flex-col gap-1.5">
      {label}
      <SegmentedControl
        size="xl"
        className="w-full"
        aria-labelledby={`${id}-label`}
        value={testnet ? "" : chain}
        onValueChange={(v) => onChange(v as ChainKey)}
      >
        {MAINNET_KEYS.map((k) => (
          <SegmentedControlItem key={k} value={k} className="px-2">
            <ChainLabel chain={k} short />
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <button
        type="button"
        aria-expanded={showTests}
        aria-controls={`${id}-tests`}
        disabled={testnet}
        onClick={() => setUnfolded((s) => !s)}
        className="flex w-fit items-center gap-1 rounded-sm py-0.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 disabled:cursor-default disabled:hover:text-muted-foreground focus-visible:ring-ring/50"
      >
        {t("baskets.dialog.testNetworks")}
        <ChevronDownIcon className={cn("size-3.5 transition-transform motion-reduce:transition-none", showTests && "rotate-180")} aria-hidden="true" />
      </button>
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
    </div>
  );
}
