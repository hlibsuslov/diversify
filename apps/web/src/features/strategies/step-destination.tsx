import { SendIcon, VaultIcon, WalletIcon } from "lucide-react";
import type { ChainKey } from "@accrue/shared";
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
          { value: "forward", icon: SendIcon, label: t("strategies.destination.forward"), hint: t("strategies.settings.forwardHint") },
        ]}
      />
      {draft.destMode === "forward" && (
        <SettingRow id="s-forward" label={t("strategies.destination.sendTo")} help={t("strategies.settings.forwardHelp")} error={errors.forwardTo} layout="stack">
          <AddressBookSelect id="s-forward" chain={chain} value={draft.forwardTo} onChange={(forwardTo) => onChange({ forwardTo })} invalid={Boolean(errors.forwardTo)} />
        </SettingRow>
      )}
    </Step>
  );
}
