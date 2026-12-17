import { CheckIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { CHAIN_STABLES, CHAINS, normalizeAsset, type ChainKey } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TokenPicker } from "@/components/common/token-picker";
import { AssetSymbol } from "@/components/common/token-amount";
import { TokenIcon } from "@/components/common/token-icon";
import { useT } from "@/lib/i18n";
import type { StrategyDraft } from "./strategy-draft";
import { SettingRow } from "./strategy-ui";

interface Props {
  chain: ChainKey | undefined;
  draft: StrategyDraft;
  error?: string | undefined;
  panel?: boolean;
  onChange: (patch: Partial<StrategyDraft>) => void;
}

/**
 * What pays for the strategy's buys: the chain's stablecoins by default, other tokens on request, or any token.
 * The chain's coin is a separate, discouraged option: on the strategy's wallet it pays the network fees.
 */
export function TriggerAssetsField({ chain, draft, error, panel = false, onChange }: Props) {
  const t = useT();
  const symbol = chain ? CHAINS[chain].nativeSymbol : t("strategies.trigger.nativeFallback");
  const stables = chain ? CHAIN_STABLES[chain] : [];
  const canonical = (addr: string) => (chain ? normalizeAsset(chain, addr) : addr);
  const chosen = new Set(draft.triggerTokens.map(canonical));
  const stableOn = stables.filter((s) => chosen.has(s.address)).map((s) => s.address);
  const others = draft.triggerTokens.filter((addr) => !stables.some((s) => s.address === canonical(addr)));
  // Stablecoins keep the chain's order, the tokens the person added come after them.
  const setStables = (on: string[]) => onChange({ triggerTokens: [...stables.filter((s) => on.includes(s.address)).map((s) => s.address), ...others] });
  const addToken = (addr: string) => !chosen.has(canonical(addr)) && onChange({ triggerTokens: [...draft.triggerTokens, addr] });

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
    <>
      <SettingRow
        label={<span id="trigger-label">{t("strategies.trigger.label")}</span>}
        error={error}
        layout={panel ? "side" : "stack"}
        className={panel ? "sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:items-start" : undefined}
      >
        <div className="flex flex-col gap-3">
          <SegmentedControl
            role="radiogroup"
            value={draft.triggerMode}
            onValueChange={(v) => onChange({ triggerMode: v as StrategyDraft["triggerMode"] })}
            aria-labelledby="trigger-label"
            className="w-full sm:w-fit"
          >
            <SegmentedControlItem value="specific">{t("strategies.trigger.chosen")}</SegmentedControlItem>
            <SegmentedControlItem value="any">{t("strategies.trigger.any", { symbol })}</SegmentedControlItem>
          </SegmentedControl>
          {draft.triggerMode === "specific" && (
            <div className={panel ? "flex flex-wrap items-center gap-2" : "flex flex-col gap-3"}>
              {(stables.length > 0 || others.length > 0) && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {stables.length > 0 && (
                    <ToggleGroup
                      type="multiple"
                      variant="outline"
                      size="lg"
                      spacing={1.5}
                      value={stableOn}
                      onValueChange={setStables}
                      aria-label={t("strategies.trigger.stablecoins")}
                      className="flex-wrap"
                    >
                      {stables.map((s) => (
                        <ToggleGroupItem key={s.address} value={s.address} className="gap-1.5">
                          {chain && <TokenIcon chain={chain} asset={s.address} symbol={s.symbol} size="xs" />}
                          {s.symbol}
                          {stableOn.includes(s.address) && <CheckIcon className="size-3.5" aria-hidden="true" />}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                  )}
                  {others.length > 0 && (
                    <ul className="contents" aria-label={t("strategies.trigger.chosenTokens")}>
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
              <TokenPicker
                chain={chain}
                value={null}
                placeholder={t("strategies.trigger.addToken")}
                onChange={addToken}
                className={panel ? "w-auto max-w-full" : undefined}
              />
            </div>
          )}
          {!panel && native}
        </div>
      </SettingRow>
      {panel && <div className="pt-3">{native}</div>}
    </>
  );
}
