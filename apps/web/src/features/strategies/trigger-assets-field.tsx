import { XIcon } from "lucide-react";
import { CHAINS, type ChainKey } from "@accrue/shared";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { ToggleGroup } from "@/components/ui/toggle-group";
import { TokenPicker } from "@/components/common/token-picker";
import { AssetSymbol } from "@/components/common/token-amount";
import { useT } from "@/lib/i18n";
import type { StrategyDraft } from "./strategy-draft";
import { SettingRow, SegmentItem } from "./strategy-ui";

interface Props {
  chain: ChainKey | undefined;
  draft: StrategyDraft;
  error?: string | undefined;
  onChange: (patch: Partial<StrategyDraft>) => void;
}

/** Which deposited assets count toward the pot. */
export function TriggerAssetsField({ chain, draft, error, onChange }: Props) {
  const t = useT();
  const native = chain ? CHAINS[chain].nativeSymbol : t("strategies.trigger.nativeFallback");
  return (
    <SettingRow label={<span id="trigger-label">{t("strategies.trigger.label")}</span>} help={t("strategies.help.trigger")} error={error} layout="stack">
      <div className="flex flex-col gap-3">
        <ToggleGroup
          type="single"
          variant="outline"
          value={draft.triggerMode}
          onValueChange={(v) => v && onChange({ triggerMode: v as StrategyDraft["triggerMode"] })}
          aria-labelledby="trigger-label"
          className="w-full"
        >
          <SegmentItem value="any" className="flex-1">
            {t("strategies.trigger.any")}
          </SegmentItem>
          <SegmentItem value="specific" className="flex-1">
            {t("strategies.trigger.chosen")}
          </SegmentItem>
        </ToggleGroup>
        {draft.triggerMode === "specific" && (
          <>
            <Field orientation="horizontal">
              <Checkbox id="trigger-native" checked={draft.triggerNative} onCheckedChange={(v) => onChange({ triggerNative: v === true })} />
              <FieldLabel htmlFor="trigger-native" className="font-normal">
                {native}
              </FieldLabel>
            </Field>
            {draft.triggerTokens.length > 0 && (
              <ul className="flex flex-wrap gap-1.5" aria-label={t("strategies.trigger.chosenTokens")}>
                {draft.triggerTokens.map((addr) => (
                  <li key={addr}>
                    <Badge variant="secondary" className="h-6 gap-1 pr-1">
                      {chain ? <AssetSymbol chain={chain} asset={addr} /> : addr}
                      <button
                        type="button"
                        aria-label={t("strategies.trigger.removeToken")}
                        className="rounded-sm p-0.5 outline-none hover:bg-foreground/10 focus-visible:bg-foreground/15"
                        onClick={() => onChange({ triggerTokens: draft.triggerTokens.filter((a) => a !== addr) })}
                      >
                        <XIcon className="size-3" />
                      </button>
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
            <TokenPicker chain={chain} value={null} placeholder={t("strategies.trigger.addToken")} onChange={(addr) => !draft.triggerTokens.includes(addr) && onChange({ triggerTokens: [...draft.triggerTokens, addr] })} />
          </>
        )}
      </div>
    </SettingRow>
  );
}
