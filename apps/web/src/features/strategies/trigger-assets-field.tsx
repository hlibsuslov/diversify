import { useState } from "react";
import { PlusIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { CHAIN_STABLES, CHAINS, normalizeAsset, type ChainKey } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { AssetPicker } from "@/components/common/asset-picker";
import { AssetSymbol } from "@/components/common/token-amount";
import { TokenIcon } from "@/components/common/token-icon";
import { useT } from "@/lib/i18n";
import type { StrategyDraft } from "./strategy-draft";

interface Props {
  chain: ChainKey | undefined;
  draft: StrategyDraft;
  usesLanes: boolean;
  error?: string | undefined;
  onChange: (patch: Partial<StrategyDraft>) => void;
}

/**
 * What pays for the strategy's buys: the chain's stablecoins by default, other tokens on request, or any token.
 * The chain's coin is a separate, discouraged option: on the strategy's wallet it pays the network fees.
 */
export function TriggerAssetsField({ chain, draft, usesLanes, error, onChange }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const any = draft.triggerMode === "any";
  const symbol = chain ? CHAINS[chain].nativeSymbol : t("strategies.trigger.nativeFallback");
  const stables = chain ? CHAIN_STABLES[chain] : [];
  const canonical = (addr: string) => (chain ? normalizeAsset(chain, addr) : addr);
  // A wildcard covers both stablecoins on lanes. Never spend the dormant single-chain selection
  // when the owner edits one of those switches.
  const selected = any ? [] : draft.triggerTokens;
  const chosen = new Set(selected.map(canonical));
  const stableOn = stables.filter((s) => any || chosen.has(s.address)).map((s) => s.address);
  const others = selected.filter((addr) => !stables.some((s) => s.address === canonical(addr)));
  // Stablecoins keep the chain's order, the tokens the person added come after them.
  const setStable = (address: string, enabled: boolean) => {
    const next = stables.filter((s) => (s.address === address ? enabled : stableOn.includes(s.address)));
    onChange({ triggerMode: "specific", triggerTokens: [...next.map((s) => s.address), ...others] });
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
    <fieldset className="flex min-w-0 flex-col gap-2.5" aria-labelledby="trigger-label" aria-describedby={error ? "trigger-error" : undefined}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span id="trigger-label" className="text-sm font-medium">
          {t("strategies.trigger.label")}
        </span>
        {!usesLanes && (
          <FieldLabel htmlFor="trigger-any" className="min-h-8 cursor-pointer font-normal">
            {t("strategies.trigger.any")}
            <Switch
              id="trigger-any"
              checked={any}
              disabled={!chain}
              aria-describedby={any ? "trigger-any-help" : undefined}
              onCheckedChange={(checked) =>
                onChange({
                  triggerMode: checked ? "any" : "specific",
                  ...(!checked && !draft.triggerNative && draft.triggerTokens.length === 0 && { triggerTokens: stables.map((s) => s.address) }),
                })
              }
            />
          </FieldLabel>
        )}
      </div>
      {any && !usesLanes ? (
        <p id="trigger-any-help" className="rounded-xl bg-primary/10 px-4 py-3 text-sm">
          {t(draft.triggerNative ? "strategies.trigger.anyWithNative" : "strategies.trigger.anyHelp", { symbol })}
        </p>
      ) : (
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
          {!usesLanes && (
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
          {!usesLanes && chain && open && (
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
      {usesLanes && !error && <p className="text-sm text-muted-foreground">{t(any ? "strategies.trigger.anyOnLanes" : "strategies.trigger.stablesOnly")}</p>}
      {(!usesLanes || draft.triggerNative) && native}
      {error && (
        <FieldError id="trigger-error" className="text-xs">
          {error}
        </FieldError>
      )}
    </fieldset>
  );
}
