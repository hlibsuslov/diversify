import { ZapIcon } from "lucide-react";
import { CHAINS, type ChainKey, type DeliveryPolicy } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Notice } from "@/components/common/notice";
import { useT } from "@/lib/i18n";
import { DestinationPicker } from "./destination-picker";
import { familyLabel, type DeliveryFamily } from "./lane-model";
import { familyField, type DraftErrors, type StrategyDraft } from "./strategy-draft";
import { Decision, Reveal } from "./step-section";
import { sectionId } from "./strategy-form-nav";
import { describedBy, RadioRows, SettingRow } from "./strategy-ui";

interface Props {
  chain: ChainKey | undefined;
  draft: StrategyDraft;
  errors: DraftErrors;
  onChange: (patch: Partial<StrategyDraft>) => void;
  /** The chain families the strategy's baskets buy on: with more than one, each lane sends to its own family's address. */
  families?: readonly DeliveryFamily[];
}

/**
 * Where purchases go: sent to an address from the address book (a new strategy starts here, with nothing picked), or kept in
 * the strategy's wallet. A basket across chain families takes one address per family. How they get there is in the details list.
 */
export function StepDestination({ chain, draft, errors, onChange, families = [] }: Props) {
  const t = useT();
  const forward = draft.destMode === "forward";
  // An address not saved yet for another chain of its family: the picker's "Add for <chain>" says it and fixes it, so the row
  // keeps its red outline without repeating the same thing in words.
  const shownError = (error: string | undefined, alsoOn: readonly ChainKey[]) =>
    alsoOn.some((c) => error === t("strategies.errors.forwardAlso", { chain: CHAINS[c].name })) ? undefined : error;
  return (
    <Decision
      id={sectionId("destination")}
      title={t("strategies.destination.title")}
      aside={
        <SegmentedControl
          role="radiogroup"
          size="default"
          aria-label={t("strategies.destination.aria")}
          value={draft.destMode}
          onValueChange={(v) => onChange({ destMode: v as StrategyDraft["destMode"] })}
        >
          <SegmentedControlItem value="forward">{t("strategies.destination.forwardShort")}</SegmentedControlItem>
          <SegmentedControlItem value="hold">{t("strategies.destination.holdShort")}</SegmentedControlItem>
        </SegmentedControl>
      }
    >
      {forward ? (
        <Reveal key="forward" className="flex flex-col gap-3">
          {families.length > 1 ? (
            families.map((f) => {
              const field = familyField(f);
              const id = `s-forward-${f.family}`;
              const error = shownError(errors[field], f.chains.slice(1));
              return (
                <SettingRow
                  key={f.family}
                  id={id}
                  label={familyLabel(f)}
                  help={f.later ? t("strategies.destination.later") : undefined}
                  error={error}
                  layout="stack"
                >
                  <DestinationPicker
                    id={id}
                    chain={f.chains[0]}
                    alsoOn={f.chains.slice(1)}
                    value={draft[field]}
                    onChange={(address) => onChange({ [field]: address })}
                    invalid={Boolean(errors[field])}
                    describedBy={describedBy(id, Boolean(error), Boolean(f.later))}
                  />
                  {f.later && draft[field] && (
                    <Button type="button" variant="ghost" size="sm" className="mt-1" onClick={() => onChange({ [field]: "" })}>
                      {t("strategies.destination.clear")}
                    </Button>
                  )}
                </SettingRow>
              );
            })
          ) : (
            <SettingRow
              id="s-forward"
              label={t("strategies.destination.sendTo")}
              error={shownError(errors.forwardTo, families[0]?.chains.slice(1) ?? [])}
              layout="stack"
            >
              <DestinationPicker
                id="s-forward"
                chain={chain}
                alsoOn={families[0]?.chains.slice(1) ?? []}
                value={draft.forwardTo}
                onChange={(forwardTo) => onChange({ forwardTo })}
                invalid={Boolean(errors.forwardTo)}
                describedBy={describedBy("s-forward", Boolean(shownError(errors.forwardTo, families[0]?.chains.slice(1) ?? [])), false)}
              />
            </SettingRow>
          )}
          {draft.legacyForward && draft.delivery === "forward" && (
            <Notice icon={ZapIcon} title={t("strategies.destination.delivery.legacyTitle")} detail={t("strategies.destination.delivery.legacyBody")} />
          )}
        </Reveal>
      ) : (
        <Reveal key="hold">
          <p className="text-sm text-muted-foreground">{t("strategies.settings.holdHint")}</p>
        </Reveal>
      )}
    </Decision>
  );
}

/** How purchases reach the address: a choice with consequences, so each way says what it means. */
export function DeliveryFields({ draft, onChange }: Pick<Props, "draft" | "onChange">) {
  const t = useT();
  const ways: DeliveryPolicy[] = ["direct_or_forward", "direct_or_defer", "forward"];
  return (
    <RadioRows<DeliveryPolicy>
      value={draft.delivery}
      onValueChange={(delivery) => onChange({ delivery })}
      label={t("strategies.destination.delivery.aria")}
      choices={ways.map((w) => ({ value: w, label: t(`strategies.destination.delivery.${w}`), hint: t(`strategies.destination.delivery.summary.${w}`) }))}
    />
  );
}
