import { TriangleAlertIcon, XIcon } from "lucide-react";
import { CHAIN_STABLES, CHAINS, normalizeAsset, type ChainKey } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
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
  const setStable = (address: string, enabled: boolean) => {
    const next = stables.filter((s) => (s.address === address ? enabled : stableOn.includes(s.address)));
    onChange({ triggerTokens: [...next.map((s) => s.address), ...others] });
  };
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
    <SettingRow
      label={<span id="trigger-label">{t("strategies.trigger.label")}</span>}
      error={error}
      layout={panel ? "side" : "stack"}
      className={panel ? "sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:items-start" : undefined}
    >
      <div className="flex flex-col gap-3">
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
          <div className="flex min-w-0 flex-col gap-2">
            {chain && stables.length > 0 && (
              <fieldset className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(8.25rem,100%),1fr))] gap-2">
                <legend className="sr-only">{t("strategies.trigger.stablecoins")}</legend>
                {stables.map((s) => (
                  <label
                    htmlFor={`stable-${s.address}`}
                    key={s.address}
                    className="flex min-h-12 cursor-pointer items-center gap-2 rounded-xl bg-muted/60 px-3 text-sm font-medium hover:bg-muted"
                  >
                    <TokenIcon chain={chain} asset={s.address} symbol={s.symbol} size="md" />
                    <span className="min-w-0 flex-1 wrap-anywhere">{s.symbol}</span>
                    <Switch
                      id={`stable-${s.address}`}
                      size="sm"
                      aria-label={s.symbol}
                      checked={stableOn.includes(s.address)}
                      onCheckedChange={(on) => setStable(s.address, on)}
                    />
                  </label>
                ))}
              </fieldset>
            )}
            <div className="flex flex-wrap items-center gap-2">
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
              <TokenPicker
                chain={chain}
                value={null}
                placeholder={t("strategies.trigger.addToken")}
                onChange={addToken}
                className="w-auto max-w-full border-0 bg-transparent text-link shadow-none [&_span]:text-link"
              />
            </div>
          </div>
        )}
        {native}
      </div>
    </SettingRow>
  );
}
