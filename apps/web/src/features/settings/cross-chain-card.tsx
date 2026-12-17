import { useState } from "react";
import { InfoIcon, RouteIcon } from "lucide-react";
import { toast } from "sonner";
import type { Settings } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useSetCrossChain } from "@/hooks/use-settings";
import { normalizeDecimal } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { ChainLanesDialog } from "./chain-lanes-dialog";
import { CrossChainPreviewDialog } from "./cross-chain-preview-dialog";
import { NumberInput } from "./settings-form";
import { focusFirstInvalid, SettingsGroup, SettingsNote, SettingsRow, SettingsSaveBar, SettingsSection } from "./settings-section";

function pctOf(value: string, max: number): number | null {
  const n = Number(normalizeDecimal(value));
  return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
}

/** Whether USDC may be bridged between chains at all (owner only, off by default), and the bounds a route must stay within. */
export function CrossChainCard({ settings }: { settings: Settings }) {
  const t = useT();
  const cc = settings.crossChain;
  const mutation = useSetCrossChain();
  const [confirmOn, setConfirmOn] = useState(false);
  const [fee, setFee] = useState(String(cc.maxBridgeFeePct));
  const [gain, setGain] = useState(String(cc.minGainPct));
  const [errors, setErrors] = useState<{ fee?: string; gain?: string }>({});
  const dirty = fee !== String(cc.maxBridgeFeePct) || gain !== String(cc.minGainPct);

  function saveBounds() {
    const maxBridgeFeePct = pctOf(fee, 5);
    const minGainPct = pctOf(gain, 50);
    const found = {
      ...(maxBridgeFeePct === null && { fee: t("settings.crossChain.feeRange") }),
      ...(minGainPct === null && { gain: t("settings.crossChain.gainRange") }),
    };
    setErrors(found);
    if (maxBridgeFeePct === null || minGainPct === null) return focusFirstInvalid();
    // mutateAsync: a save remounts this card with the server state, and mutate's own callbacks would be dropped with it.
    // A failure is already reported by the query client's error toast.
    mutation.mutateAsync({ maxBridgeFeePct, minGainPct }).then(
      () => toast.success(t("settings.crossChain.saved")),
      () => undefined,
    );
  }

  return (
    <SettingsSection
      id="cross-chain"
      icon={RouteIcon}
      title={t("settings.crossChain.title")}
      description={t("settings.crossChain.desc")}
      badge={<Badge variant={cc.enabled ? "warning" : "neutral"}>{cc.enabled ? t("settings.crossChain.on") : t("settings.crossChain.off")}</Badge>}
    >
      <SettingsGroup>
        <SettingsRow inline label={t("settings.crossChain.enable")} help={t("settings.crossChain.enableHelp")} htmlFor="cc-enabled">
          <Switch
            id="cc-enabled"
            checked={cc.enabled}
            disabled={mutation.isPending}
            onCheckedChange={(on) =>
              on
                ? setConfirmOn(true)
                : mutation.mutateAsync({ enabled: false }).then(
                    () => toast.success(t("settings.crossChain.offToast")),
                    () => undefined,
                  )
            }
          />
        </SettingsRow>
        <SettingsRow inline label={t("settings.crossChain.maxFee")} help={t("settings.crossChain.maxFeeHelp")} htmlFor="cc-fee" error={errors.fee}>
          <NumberInput id="cc-fee" mode="decimal" value={fee} invalid={Boolean(errors.fee)} suffix="%" onChange={setFee} />
        </SettingsRow>
        <SettingsRow inline label={t("settings.crossChain.minGain")} help={t("settings.crossChain.minGainHelp")} htmlFor="cc-gain" error={errors.gain}>
          <NumberInput id="cc-gain" mode="decimal" value={gain} invalid={Boolean(errors.gain)} suffix="%" onChange={setGain} />
        </SettingsRow>
        <SettingsRow label={t("settings.crossChain.compare")} help={t("settings.crossChain.compareHelp")}>
          <CrossChainPreviewDialog />
        </SettingsRow>
        <SettingsRow label={t("settings.crossChain.lanes.row")} help={t("settings.crossChain.lanes.rowHelp")}>
          <ChainLanesDialog />
        </SettingsRow>
        <SettingsNote>
          <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{t("settings.crossChain.note")}</span>
        </SettingsNote>
      </SettingsGroup>
      <SettingsSaveBar
        dirty={dirty}
        pending={mutation.isPending}
        scope={t("settings.crossChain.title")}
        onSave={saveBounds}
        onDiscard={() => {
          setFee(String(cc.maxBridgeFeePct));
          setGain(String(cc.minGainPct));
          setErrors({});
        }}
      />
      <ConfirmDialog
        open={confirmOn}
        onOpenChange={setConfirmOn}
        title={t("settings.crossChain.confirmTitle")}
        description={t("settings.crossChain.confirmDesc")}
        confirmLabel={t("settings.crossChain.confirmLabel")}
        pending={mutation.isPending}
        onConfirm={async () => {
          await mutation.mutateAsync({ enabled: true });
          toast.warning(t("settings.crossChain.onToast"));
        }}
      />
    </SettingsSection>
  );
}
