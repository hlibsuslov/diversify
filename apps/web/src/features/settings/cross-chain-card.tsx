import { useEffect, useState } from "react";
import { InfoIcon, RouteIcon } from "lucide-react";
import { toast } from "sonner";
import type { Settings } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useSetCrossChain } from "@/hooks/use-settings";
import { normalizeDecimal } from "@/lib/format";
import { formatPct, formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { useSearchParams } from "react-router";
import { ChainLanesDialog } from "./chain-lanes-dialog";
import { CrossChainPreviewDialog } from "./cross-chain-preview-dialog";
import { NumberInput } from "./number-field";
import { RowStatus, trackRow } from "./row-status";
import { TransferUsage } from "./transfer-usage";
import { focusFirstInvalid, SettingsGroup, SettingsNote, SettingsRow, SettingsSaveBar, SettingsSection } from "./settings-section";

function pctOf(value: string, max: number): number | null {
  const n = Number(normalizeDecimal(value));
  return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
}

/** An amount in USD of 0 or more, or null when the text is not one. */
function usdOf(value: string): number | null {
  const n = Number(normalizeDecimal(value));
  return value.trim() !== "" && Number.isFinite(n) && n >= 0 ? n : null;
}

/** Whether USDC may be bridged between chains at all (owner only, off by default), and the bounds a route must stay within. */
export function CrossChainCard({ settings }: { settings: Settings }) {
  const t = useT();
  const cc = settings.crossChain;
  const mutation = useSetCrossChain();
  const [confirmOn, setConfirmOn] = useState(false);
  const [confirmLanes, setConfirmLanes] = useState(false);
  // A waiting sum links here with the limit that would let it go: filled in, saved only by the owner.
  const [params] = useSearchParams();
  const asked = pctOf(params.get("bridgeFee") ?? "", 5);
  const suggested = asked !== null && asked > cc.maxBridgeFeePct ? asked : null;
  const [fee, setFee] = useState(String(suggested ?? cc.maxBridgeFeePct));
  useEffect(() => {
    if (suggested === null) return;
    // After the section's own scroll to its hash: the field must end up in view, with its hint.
    const frame = requestAnimationFrame(() => {
      const field = document.getElementById("cc-fee");
      field?.focus({ preventScroll: true });
      field?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [suggested]);
  const [gain, setGain] = useState(String(cc.minGainPct));
  const [inTransit, setInTransit] = useState(String(cc.maxInTransitUsd));
  const [daily, setDaily] = useState(String(cc.dailyTransferUsd));
  const [errors, setErrors] = useState<{ fee?: string; gain?: string; inTransit?: string; daily?: string }>({});
  const dirty =
    fee !== String(cc.maxBridgeFeePct) || gain !== String(cc.minGainPct) || inTransit !== String(cc.maxInTransitUsd) || daily !== String(cc.dailyTransferUsd);

  function saveBounds() {
    const maxBridgeFeePct = pctOf(fee, 5);
    const minGainPct = pctOf(gain, 50);
    const maxInTransitUsd = usdOf(inTransit);
    const dailyTransferUsd = usdOf(daily);
    const found = {
      ...(maxBridgeFeePct === null && { fee: t("settings.crossChain.feeRange") }),
      ...(minGainPct === null && { gain: t("settings.crossChain.gainRange") }),
      ...(maxInTransitUsd === null && { inTransit: t("settings.crossChain.usdRange") }),
      ...(dailyTransferUsd === null && { daily: t("settings.crossChain.usdRange") }),
    };
    setErrors(found);
    if (maxBridgeFeePct === null || minGainPct === null || maxInTransitUsd === null || dailyTransferUsd === null) return focusFirstInvalid();
    // mutateAsync: a save remounts this card with the server state, and mutate's own callbacks would be dropped with it.
    // A failure is already reported by the query client's error toast.
    mutation.mutateAsync({ maxBridgeFeePct, minGainPct, maxInTransitUsd, dailyTransferUsd }).then(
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
      badge={<Badge variant={cc.enabled ? "success" : "neutral"}>{cc.enabled ? t("settings.crossChain.on") : t("settings.crossChain.off")}</Badge>}
    >
      <SettingsGroup>
        <SettingsRow inline label={t("settings.crossChain.enable")} help={t("settings.crossChain.enableHelp")} htmlFor="cc-enabled">
          <RowStatus id="cc-enabled" />
          <Switch
            id="cc-enabled"
            checked={cc.enabled}
            disabled={mutation.isPending}
            onCheckedChange={(on) =>
              on
                ? setConfirmOn(true)
                : trackRow("cc-enabled", () => mutation.mutateAsync({ enabled: false })).then(
                    () => toast.success(t("settings.crossChain.offToast")),
                    () => undefined,
                  )
            }
          />
        </SettingsRow>
        <SettingsRow
          inline
          label={t("settings.crossChain.autoLanes")}
          help={t(cc.enabled || cc.autoLanes ? "settings.crossChain.autoLanesHelp" : "settings.crossChain.autoLanesNeeds")}
          htmlFor="cc-auto-lanes"
        >
          <RowStatus id="cc-auto-lanes" />
          <Switch
            id="cc-auto-lanes"
            checked={cc.autoLanes}
            disabled={mutation.isPending || (!cc.enabled && !cc.autoLanes)}
            onCheckedChange={(on) =>
              on
                ? setConfirmLanes(true)
                : trackRow("cc-auto-lanes", () => mutation.mutateAsync({ autoLanes: false })).then(
                    () => toast.success(t("settings.crossChain.autoLanesOffToast")),
                    () => undefined,
                  )
            }
          />
        </SettingsRow>
        <SettingsRow
          field
          label={t("settings.crossChain.maxFee")}
          help={
            suggested === null
              ? t("settings.crossChain.maxFeeHelp")
              : t("settings.crossChain.maxFeeFor", { pct: formatPct(suggested, { digits: 1 }), usd: formatUsd(Number(params.get("for"))) })
          }
          htmlFor="cc-fee"
          error={errors.fee}
        >
          <NumberInput id="cc-fee" mode="decimal" value={fee} invalid={Boolean(errors.fee)} suffix="%" onChange={setFee} />
        </SettingsRow>
        <SettingsRow field label={t("settings.crossChain.minGain")} help={t("settings.crossChain.minGainHelp")} htmlFor="cc-gain" error={errors.gain}>
          <NumberInput id="cc-gain" mode="decimal" value={gain} invalid={Boolean(errors.gain)} suffix="%" onChange={setGain} />
        </SettingsRow>
        <SettingsRow
          field
          label={t("settings.crossChain.maxInTransit")}
          help={t("settings.crossChain.maxInTransitHelp")}
          htmlFor="cc-in-transit"
          error={errors.inTransit}
        >
          <NumberInput id="cc-in-transit" mode="decimal" value={inTransit} invalid={Boolean(errors.inTransit)} suffix="USD" onChange={setInTransit} />
        </SettingsRow>
        <SettingsRow
          field
          label={t("settings.crossChain.dailyTransfer")}
          help={t("settings.crossChain.dailyTransferHelp")}
          htmlFor="cc-daily"
          error={errors.daily}
        >
          <NumberInput id="cc-daily" mode="decimal" value={daily} invalid={Boolean(errors.daily)} suffix="USD" onChange={setDaily} />
        </SettingsRow>
        <TransferUsage settings={cc} />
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
          setInTransit(String(cc.maxInTransitUsd));
          setDaily(String(cc.dailyTransferUsd));
          setErrors({});
        }}
      />
      <ConfirmDialog
        open={confirmOn}
        onOpenChange={setConfirmOn}
        title={t("settings.crossChain.confirmTitle")}
        description={t("settings.crossChain.confirmDesc")}
        confirmLabel={t("settings.crossChain.confirmLabel")}
        variant="warning"
        pending={mutation.isPending}
        onConfirm={async () => {
          await mutation.mutateAsync({ enabled: true });
          toast.warning(t("settings.crossChain.onToast"));
        }}
      />
      <ConfirmDialog
        open={confirmLanes}
        onOpenChange={setConfirmLanes}
        title={t("settings.crossChain.autoLanesConfirmTitle")}
        description={t("settings.crossChain.autoLanesConfirmDesc")}
        confirmLabel={t("settings.crossChain.autoLanesConfirmLabel")}
        pending={mutation.isPending}
        onConfirm={async () => {
          await mutation.mutateAsync({ autoLanes: true });
          toast.warning(t("settings.crossChain.autoLanesOnToast"));
        }}
      />
    </SettingsSection>
  );
}
