import { ArrowRightLeftIcon, CornerDownRightIcon, VaultIcon, WalletIcon, ZapIcon } from "lucide-react";
import { WalletForwardIcon } from "@/components/common/financial-icons";
import type { ChainKey, DeliveryPolicy } from "@diversify/shared";
import { AddressBookSelect } from "@/components/common/address-book-select";
import { Notice } from "@/components/common/notice";
import { useT } from "@/lib/i18n";
import type { DraftErrors, StrategyDraft } from "./strategy-draft";
import { Step } from "./step-section";
import { sectionId } from "./strategy-form-nav";
import { ChoiceCards, SettingRow } from "./strategy-ui";

interface Props {
  chain: ChainKey | undefined;
  draft: StrategyDraft;
  errors: DraftErrors;
  onChange: (patch: Partial<StrategyDraft>) => void;
}

/** Where the tokens end up after a buy. */
export function StepDestination({ chain, draft, errors, onChange }: Props) {
  const t = useT();
  return (
    <Step id={sectionId("destination")} title={t("strategies.destination.title")} icon={VaultIcon}>
      <ChoiceCards
        value={draft.destMode}
        onValueChange={(destMode) => onChange({ destMode })}
        label={t("strategies.destination.aria")}
        columns={2}
        choices={[
          { value: "hold", icon: WalletIcon, label: t("strategies.destination.hold"), hint: t("strategies.settings.holdHint") },
          { value: "forward", icon: WalletForwardIcon, label: t("strategies.destination.forward"), hint: t("strategies.settings.forwardHint") },
        ]}
      />
      {draft.destMode === "forward" && (
        <>
          <SettingRow id="s-forward" label={t("strategies.destination.sendTo")} error={errors.forwardTo} layout="stack">
            <AddressBookSelect
              id="s-forward"
              chain={chain}
              value={draft.forwardTo}
              onChange={(forwardTo) => onChange({ forwardTo })}
              invalid={Boolean(errors.forwardTo)}
            />
          </SettingRow>
          {draft.legacyForward && draft.delivery === "forward" && (
            <Notice icon={ZapIcon} title={t("strategies.destination.delivery.legacyTitle")} detail={t("strategies.destination.delivery.legacyBody")} />
          )}
          <div className="flex flex-col gap-2">
            <ChoiceCards<DeliveryPolicy>
              value={draft.delivery}
              onValueChange={(delivery) => onChange({ delivery })}
              label={t("strategies.destination.delivery.aria")}
              columns={3}
              choices={[
                {
                  value: "direct_or_forward",
                  icon: CornerDownRightIcon,
                  label: t("strategies.destination.delivery.direct_or_forward"),
                  hint: t("strategies.destination.delivery.summary.direct_or_forward"),
                },
                {
                  value: "direct_or_defer",
                  icon: ZapIcon,
                  label: t("strategies.destination.delivery.direct_or_defer"),
                  hint: t("strategies.destination.delivery.summary.direct_or_defer"),
                },
                {
                  value: "forward",
                  icon: ArrowRightLeftIcon,
                  label: t("strategies.destination.delivery.forward"),
                  hint: t("strategies.destination.delivery.summary.forward"),
                },
              ]}
            />
          </div>
        </>
      )}
    </Step>
  );
}
