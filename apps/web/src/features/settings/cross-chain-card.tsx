import { useState } from "react";
import { InfoIcon, RouteIcon } from "lucide-react";
import { toast } from "sonner";
import type { Settings } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useSetCrossChain } from "@/hooks/use-settings";
import { normalizeDecimal } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { CrossChainPreviewDialog } from "./cross-chain-preview-dialog";
import { NumberInput } from "./settings-form";
import { SettingsGroup, SettingsNote, SettingsRow, SettingsSection } from "./settings-section";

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
    if (maxBridgeFeePct === null || minGainPct === null) return;
    mutation.mutate({ maxBridgeFeePct, minGainPct }, { onSuccess: () => toast.success(t("settings.crossChain.saved")) });
  }

  return (
    <SettingsSection
      id="cross-chain"
      icon={RouteIcon}
      title={t("settings.crossChain.title")}
      description={t("settings.crossChain.desc")}
      badge={
        <span className="inline-flex h-5 items-center rounded-md bg-muted px-1.5 text-xs font-semibold tracking-wider">
          {cc.enabled ? t("settings.crossChain.on") : t("settings.crossChain.off")}
        </span>
      }
    >
      <SettingsGroup>
        <SettingsRow inline label={t("settings.crossChain.enable")} help={t("settings.crossChain.enableHelp")} htmlFor="cc-enabled">
          <Switch
            id="cc-enabled"
            checked={cc.enabled}
            disabled={mutation.isPending}
            onCheckedChange={(on) =>
              on ? setConfirmOn(true) : mutation.mutate({ enabled: false }, { onSuccess: () => toast.success(t("settings.crossChain.offToast")) })
            }
          />
        </SettingsRow>
        <SettingsRow label={t("settings.crossChain.maxFee")} help={t("settings.crossChain.maxFeeHelp")} htmlFor="cc-fee" error={errors.fee}>
          <NumberInput id="cc-fee" mode="decimal" value={fee} invalid={Boolean(errors.fee)} suffix="%" onChange={setFee} />
        </SettingsRow>
        <SettingsRow label={t("settings.crossChain.minGain")} help={t("settings.crossChain.minGainHelp")} htmlFor="cc-gain" error={errors.gain}>
          <NumberInput id="cc-gain" mode="decimal" value={gain} invalid={Boolean(errors.gain)} suffix="%" onChange={setGain} />
        </SettingsRow>
        <SettingsRow label={t("settings.crossChain.compare")} help={t("settings.crossChain.compareHelp")}>
          <CrossChainPreviewDialog />
        </SettingsRow>
      </SettingsGroup>
      {dirty && (
        <div className="flex justify-end gap-2">
          <Button
            variant="outline"
            onClick={() => {
              setFee(String(cc.maxBridgeFeePct));
              setGain(String(cc.minGainPct));
              setErrors({});
            }}
          >
            {t("settings.form.discard")}
          </Button>
          <Button onClick={saveBounds} disabled={mutation.isPending}>
            {mutation.isPending && <Spinner data-icon="inline-start" />}
            {t("settings.form.save")}
          </Button>
        </div>
      )}
      <SettingsNote>
        <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>{t("settings.crossChain.note")}</span>
      </SettingsNote>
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
