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
const LABEL = "text-sm text-muted-foreground";

/**
 * The basket's chain, as a cell of the fields row: the main networks as the choice in view; test networks and the simulator folded
 * under "Test networks" (they open on a line of their own, across the row), open only when one of them is the basket's. A saved
 * basket's chain is fixed, so it is shown, not offered.
 */
export function BasketChainField({ chain, fixed, onChange }: { chain: ChainKey; fixed: boolean; onChange: (chain: ChainKey) => void }) {
  const t = useT();
  const id = useId();
  const testnet = CHAINS[chain].testnet;
  // A test network chosen (by hand, or by a draft restored after the window opened) keeps the list unfolded.
  const [unfolded, setUnfolded] = useState(false);
  const showTests = unfolded || testnet;

  if (fixed)
    return (
      // biome-ignore lint/a11y/useSemanticElements: a fieldset's legend can't sit in the row's grid like the other labels
      <div role="group" aria-labelledby={`${id}-label`} aria-describedby={`${id}-fixed`} className="flex min-w-0 flex-col gap-1.5">
        <span id={`${id}-label`} className={LABEL}>
          {t("baskets.dialog.baseNetwork")}
        </span>
        <div className="flex h-control-form items-center gap-2 text-sm font-medium whitespace-nowrap" title={t("baskets.dialog.chainFixed")}>
          <ChainLabel chain={chain} short />
          <span aria-hidden="true" className="text-xs font-normal text-muted-foreground">
            · {t("baskets.editor.fixed")}
          </span>
          <span id={`${id}-fixed`} className="sr-only">
            {t("baskets.dialog.chainFixed")}
          </span>
        </div>
      </div>
    );

  return (
    <>
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex items-center justify-between gap-4">
          <span id={`${id}-label`} className={LABEL}>
            {t("baskets.dialog.baseNetwork")}
          </span>
          <button
            type="button"
            aria-expanded={showTests}
            aria-controls={`${id}-tests`}
            disabled={testnet}
            onClick={() => setUnfolded((value) => !value)}
            className="flex w-fit items-center gap-1 rounded-sm text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default disabled:hover:text-muted-foreground"
          >
            {t("baskets.dialog.testNetworks")}
            <ChevronDownIcon className={cn("size-4 transition-transform motion-reduce:transition-none", showTests && "rotate-180")} aria-hidden="true" />
          </button>
        </div>
        <div className="flex h-control-form items-center">
          <SegmentedControl
            size="lg"
            width="full"
            className="lg:w-fit"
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
        </div>
      </div>
      {showTests && (
        <ToggleGroup
          id={`${id}-tests`}
          type="single"
          variant="outline"
          size="sm"
          spacing={1}
          className="col-span-full flex-wrap lg:justify-end"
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
    </>
  );
}
