import { ArrowRightLeftIcon, CornerDownRightIcon, VaultIcon, WalletIcon, ZapIcon } from "lucide-react";
import { WalletForwardIcon } from "@/components/common/financial-icons";
import type { ChainKey, DeliveryPolicy } from "@diversify/shared";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AddressBookSelect } from "@/components/common/address-book-select";
import { useT } from "@/lib/i18n";
import type { DraftErrors, StrategyDraft } from "./strategy-draft";
import { Step } from "./step-section";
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
    <Step title={t("strategies.destination.title")} description={t("strategies.settings.destDesc")} icon={VaultIcon}>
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
          <SettingRow
            id="s-forward"
            label={t("strategies.destination.sendTo")}
            help={t("strategies.settings.forwardHelp")}
            error={errors.forwardTo}
            layout="stack"
          >
            <AddressBookSelect
              id="s-forward"
              chain={chain}
              value={draft.forwardTo}
              onChange={(forwardTo) => onChange({ forwardTo })}
              invalid={Boolean(errors.forwardTo)}
            />
          </SettingRow>
          {draft.legacyForward && draft.delivery === "forward" && (
            <Alert variant="info">
              <ZapIcon aria-hidden="true" />
              <AlertTitle>{t("strategies.destination.delivery.legacyTitle")}</AlertTitle>
              <AlertDescription>{t("strategies.destination.delivery.legacyBody")}</AlertDescription>
            </Alert>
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
                  hint: t("strategies.destination.delivery.direct_or_forward_hint"),
                },
                {
                  value: "direct_or_defer",
                  icon: ZapIcon,
                  label: t("strategies.destination.delivery.direct_or_defer"),
                  hint: t("strategies.destination.delivery.direct_or_defer_hint"),
                },
                {
                  value: "forward",
                  icon: ArrowRightLeftIcon,
                  label: t("strategies.destination.delivery.forward"),
                  hint: t("strategies.destination.delivery.forward_hint"),
                },
              ]}
            />
            <p className="text-xs text-muted-foreground">{t("strategies.destination.delivery.once")}</p>
          </div>
        </>
      )}
    </Step>
  );
}
