import { useState } from "react";
import { PlusIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { CHAIN_STABLES, CHAINS, normalizeAsset, type ChainKey } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { AssetPicker } from "@/components/common/asset-picker";
import { AssetSymbol } from "@/components/common/token-amount";
import { TokenIcon } from "@/components/common/token-icon";
import { useT } from "@/lib/i18n";
import type { StrategyDraft } from "./strategy-draft";
import { SettingRow } from "./strategy-ui";

interface Props {
  chain: ChainKey | undefined;
  draft: StrategyDraft;
  error?: string | undefined;
  onChange: (patch: Partial<StrategyDraft>) => void;
}

/**
 * What pays for the strategy's buys: the chain's stablecoins by default, other tokens on request, or any token.
 * The chain's coin is a separate, discouraged option: on the strategy's wallet it pays the network fees.
 */
export function TriggerAssetsField({ chain, draft, error, onChange }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const multipleChains = draft.depositChains.length > 0;
  const symbol = chain ? CHAINS[chain].nativeSymbol : t("strategies.trigger.nativeFallback");
  const stables = chain ? CHAIN_STABLES[chain] : [];
  const canonical = (addr: string) => (chain ? normalizeAsset(chain, addr) : addr);
  const chosen = new Set(draft.triggerTokens.map(canonical));
  const stableOn = stables.filter((s) => chosen.has(s.address)).map((s) => s.address);
  const others = draft.triggerTokens.filter((addr) => !stables.some((s) => s.address === canonical(addr)));
  // Stablecoins keep the chain's order, the tokens the person added come after them.
  const setStable = (address: string, enabled: boolean) => {
    const next = stables.filter((s) => (s.address === address ? enabled : stableOn.includes(s.address)));
    onChange({ triggerTokens: [...next.map((s) => s.address), ...others] });
  };
  const native = (
    <Field orientation="horizontal" className="items-start">
      <Checkbox
        id="trigger-native"
        className="mt-0.5"
        checked={draft.triggerNative}
        onCheckedChange={(v) => onChange({ triggerNative: v === true })}
        aria-describedby={draft.triggerNative ? "trigger-native-help" : undefined}
      />
      <FieldContent>
        <FieldLabel htmlFor="trigger-native" className="font-normal">
          {t("strategies.trigger.native", { symbol })}
        </FieldLabel>
        {draft.triggerNative && (
          <FieldDescription id="trigger-native-help" className="flex items-start gap-2 text-sm text-warning">
            <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {t("strategies.trigger.nativeWarning", { symbol })}
          </FieldDescription>
        )}
      </FieldContent>
    </Field>
  );

  return (
    <SettingRow label={<span id="trigger-label">{t("strategies.trigger.label")}</span>} error={error} layout="stack">
      <div className="flex min-w-0 flex-col gap-3 text-foreground">
        <SegmentedControl
          value={draft.triggerMode}
          onValueChange={(v) => onChange({ triggerMode: v as StrategyDraft["triggerMode"] })}
          aria-labelledby="trigger-label"
          width="full"
          className="sm:w-fit"
        >
          <SegmentedControlItem value="specific">{t("strategies.trigger.chosen")}</SegmentedControlItem>
          <SegmentedControlItem value="any">{t("strategies.trigger.any", { symbol })}</SegmentedControlItem>
        </SegmentedControl>
        {draft.triggerMode === "specific" && (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {chain && stables.length > 0 && (
              <fieldset className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(8.25rem,100%),1fr))] gap-2 w-full sm:max-w-80">
                <legend className="sr-only">{t("strategies.trigger.stablecoins")}</legend>
                {stables.map((s) => (
                  <label
                    htmlFor={`stable-${s.address}`}
                    key={s.address}
                    className="flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border border-foreground/15 bg-foreground/4 px-2.5 text-sm font-semibold transition-colors hover:bg-foreground/8 has-[[aria-checked=true]]:bg-primary/12 has-[[aria-checked=true]]:hover:bg-primary/18"
                  >
                    <TokenIcon chain={chain} asset={s.address} symbol={s.symbol} size="md" />
                    <span className="min-w-0 wrap-anywhere">{s.symbol}</span>
                    <Switch
                      id={`stable-${s.address}`}
                      className="ml-1"
                      aria-label={s.symbol}
                      checked={stableOn.includes(s.address)}
                      onCheckedChange={(on) => setStable(s.address, on)}
                    />
                  </label>
                ))}
              </fieldset>
            )}
            {!multipleChains && (
              <Button
                type="button"
                size="xl"
                variant="outline"
                disabled={!chain}
                aria-haspopup="dialog"
                aria-expanded={open}
                className="min-h-12 rounded-xl max-sm:w-full"
                onClick={() => setOpen(true)}
              >
                <PlusIcon aria-hidden="true" /> {t("strategies.trigger.addToken")}
              </Button>
            )}
            {chain && open && (
              <AssetPicker
                key={chain}
                chain={chain}
                open={open}
                onOpenChange={setOpen}
                title={t("strategies.trigger.pickerTitle")}
                selection={{ mode: "deposits", addresses: draft.triggerTokens, onApply: (triggerTokens) => onChange({ triggerTokens }) }}
              />
            )}
            {others.length > 0 && (
              <ul className="flex w-full flex-wrap gap-2" aria-label={t("strategies.trigger.chosenTokens")}>
                {others.map((addr) => (
                  <li key={addr}>
                    <Badge variant="secondary" className="h-9 gap-1.5 pr-1.5 pl-2.5 text-sm">
                      {chain ? <AssetSymbol chain={chain} asset={addr} /> : addr}
                      <button
                        type="button"
                        aria-label={t("strategies.trigger.removeToken")}
                        className="rounded-sm p-1 outline-none hover:bg-foreground/10 focus-visible:bg-foreground/15"
                        onClick={() => onChange({ triggerTokens: draft.triggerTokens.filter((a) => a !== addr) })}
                      >
                        <XIcon className="size-3.5" />
                      </button>
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {(!multipleChains || draft.triggerNative) && native}
      </div>
    </SettingRow>
  );
}
