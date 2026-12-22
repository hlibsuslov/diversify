import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowRightLeftIcon,
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CoinsIcon,
  DatabaseIcon,
  LayersIcon,
  RotateCcwIcon,
  SettingsIcon,
  ShieldIcon,
  SlidersHorizontalIcon,
  WalletIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { Progress } from "@/components/ui/progress";
import type { Strategy } from "@diversify/shared";
import { Switch } from "@/components/ui/switch";
import { HelpLink } from "@/features/help/help-link";
import { type MessageKey, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { FeeLevelField } from "./advanced-settings";
import { baselineOf, customizedKeys, DETAIL_FIELDS, type DetailKey } from "./details-model";
import { SECTION_FIELDS } from "./settings-form-model";
import { BatchFields, StepAllocation } from "./step-allocation";
import { CostFields, LimitFields, ProtectionFields, VenueFields } from "./step-costs";
import { DeliveryFields, StepDestination } from "./step-destination";
import { ScheduleFields } from "./step-schedule";
import { LaneTransfersSwitch } from "./lane-switch";
import { StepSource } from "./step-source";
import { StepTiming } from "./step-speed";
import { StepStocks } from "./step-stocks";
import type { DraftErrors, StrategyDraft } from "./strategy-draft";
import { StrategyNameField, type StrategyFieldsProps } from "./strategy-fields";
import { StrategyReview } from "./strategy-review";
import { OPTIONAL_GROUPS, stepState, WIZARD_STEPS, wizardPosition, type StepState } from "./wizard-model";

const SECTIONS = {
  general: { label: "strategies.form.general", icon: SettingsIcon, fields: SECTION_FIELDS.name },
  source: { label: "strategies.source.title", icon: DatabaseIcon, fields: SECTION_FIELDS.source },
  allocation: { label: "strategies.allocation.title", icon: LayersIcon, fields: SECTION_FIELDS.allocation },
  timing: { label: "strategies.timing.label", icon: CalendarIcon, fields: [...DETAIL_FIELDS.schedule, ...SECTION_FIELDS.stocks] },
  destination: { label: "strategies.destination.title", icon: WalletIcon, fields: SECTION_FIELDS.destination },
  costs: { label: "strategies.advanced.costs", icon: CoinsIcon, fields: DETAIL_FIELDS.costs },
  batch: { label: "strategies.advanced.batch", icon: LayersIcon, fields: DETAIL_FIELDS.batch },
  protection: { label: "strategies.advanced.protection", icon: ShieldIcon, fields: DETAIL_FIELDS.protection },
  venue: { label: "strategies.advanced.venue", icon: ArrowRightLeftIcon, fields: DETAIL_FIELDS.venue },
  limits: { label: "strategies.advanced.limits", icon: SlidersHorizontalIcon, fields: DETAIL_FIELDS.limits },
} as const;

type SettingsGroup = keyof typeof SECTIONS;
/** A settings group, or the Review step a new strategy ends on (docs/design/strategy-wizard.md). */
export type StrategySettingsSection = SettingsGroup | "review";
const sectionKeys = Object.keys(SECTIONS) as SettingsGroup[];
/** The fields a section edits: Review edits none. */
export const sectionFields = (key: StrategySettingsSection): readonly (keyof StrategyDraft)[] => (key === "review" ? [] : SECTIONS[key].fields);
const RESET_GROUP: Partial<Record<StrategySettingsSection, DetailKey>> = {
  timing: "schedule",
  destination: "delivery",
  costs: "costs",
  batch: "batch",
  protection: "protection",
  venue: "venue",
  limits: "limits",
};

export function firstInvalidSettingsSection(errors: DraftErrors): SettingsGroup | undefined {
  return sectionKeys.find((key) => SECTIONS[key].fields.some((field) => Boolean(errors[field])));
}

/** A section's title. A new strategy names its first step after what it holds, the name. */
export function sectionLabel(key: StrategySettingsSection, wizard: boolean): MessageKey {
  if (key === "review") return "strategies.wizard.review";
  if (key === "general" && wizard) return "strategies.wizard.name";
  return SECTIONS[key].label;
}

type Props = StrategyFieldsProps & {
  /** The saved strategy, for the switches saved at once (not part of the draft); absent while one is being created. */
  strategy?: Strategy;
  section: StrategySettingsSection;
  onSectionChange: (section: StrategySettingsSection) => void;
};

/**
 * The strategy settings, one group at a time over the same draft for every group: for a saved strategy and for a new one alike. A new
 * strategy walks numbered steps (Back and Next are in the window's footer) and ends on Review; the tuning groups are optional.
 */
export function StrategySettingsPanels({ section, onSectionChange, ...props }: Props) {
  const t = useT();
  const panel = useRef<HTMLElement>(null);
  const focusSection = useRef<StrategySettingsSection | null>(null);
  const { draft, baseline, errors, notice, onChange } = props;
  const panelId = "strategy-settings-panel";
  const wizard = props.canChooseAddress;
  const label = t(sectionLabel(section, wizard));
  const resetGroup = RESET_GROUP[section];
  const canReset = resetGroup && customizedKeys(draft).includes(resetGroup);
  const position = wizard ? wizardPosition(section) : null;
  // Steps the person has opened: one left without an error is marked done on the rail.
  const [visited, setVisited] = useState<ReadonlySet<StrategySettingsSection>>(() => new Set([section]));
  if (!visited.has(section)) setVisited(new Set([...visited, section]));

  useLayoutEffect(() => {
    if (focusSection.current !== section) return;
    focusSection.current = null;
    panel.current?.focus({ preventScroll: true });
  }, [section]);

  const statusOf = (key: StrategySettingsSection) => {
    const fields = sectionFields(key);
    const invalid = fields.some((field) => Boolean(errors[field]));
    const changed = fields.some((field) => JSON.stringify(draft[field]) !== JSON.stringify(baseline[field]));
    return { invalid, changed, status: invalid ? t("strategies.form.hasError") : changed ? t("strategies.form.edited") : null };
  };

  /** Opens a section from the rail or from Review, and moves focus to it. */
  function open(key: StrategySettingsSection) {
    if (section === key) return;
    focusSection.current = key;
    onSectionChange(key);
  }

  function reset(group: DetailKey) {
    const defaults = baselineOf(draft);
    const fields = DETAIL_FIELDS[group].filter((field) => field !== "feeLevel");
    panel.current?.focus();
    onChange(Object.fromEntries(fields.map((field) => [field, defaults[field]])) as Partial<StrategyDraft>);
  }

  return (
    <div className="grid min-h-full min-w-0 gap-4 max-md:content-start md:grid-cols-[minmax(10rem,21%)_minmax(0,1fr)] md:gap-6">
      <div className="sticky top-0 z-10 flex flex-col gap-2 self-start bg-popover py-1 md:hidden">
        {position && <StepProgress {...position} />}
        <div className="relative">
          <select
            aria-label={t("strategies.form.sections")}
            aria-controls={panelId}
            className="h-11 w-full appearance-none rounded-lg border bg-background ps-3 pe-9 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            value={section}
            onChange={(event) => onSectionChange(event.target.value as StrategySettingsSection)}
          >
            {wizard ? (
              <>
                {WIZARD_STEPS.map((key, i) => {
                  const { status } = statusOf(key);
                  return (
                    <option key={key} value={key}>
                      {`${i + 1}. ${t(sectionLabel(key, true))}${status ? ` · ${status}` : ""}`}
                    </option>
                  );
                })}
                <optgroup label={t("strategies.wizard.optional")}>
                  {OPTIONAL_GROUPS.map((key) => {
                    const { status } = statusOf(key);
                    return (
                      <option key={key} value={key}>
                        {t(SECTIONS[key].label)}
                        {status ? ` · ${status}` : ""}
                      </option>
                    );
                  })}
                </optgroup>
              </>
            ) : (
              sectionKeys.map((key) => {
                const { status } = statusOf(key);
                return (
                  <option key={key} value={key}>
                    {t(SECTIONS[key].label)}
                    {status ? ` · ${status}` : ""}
                  </option>
                );
              })
            )}
          </select>
          <ChevronDownIcon aria-hidden="true" className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        </div>
      </div>
      <aside className="hidden min-w-0 border-e border-border/70 pe-3 md:block">
        {wizard ? (
          <nav
            aria-label={t("strategies.form.sections")}
            className="flex flex-col gap-0.5 py-0.5 [@media(min-height:43rem)]:sticky [@media(min-height:43rem)]:top-0"
          >
            <ol className="flex flex-col gap-0.5">
              {WIZARD_STEPS.map((key, i) => {
                const { invalid, status } = statusOf(key);
                return (
                  <li key={key}>
                    <RailButton
                      section={key}
                      text={t(sectionLabel(key, true))}
                      status={status}
                      current={section === key}
                      mark={<StepMark n={i + 1} state={stepState(key, section, invalid, visited.has(key))} />}
                      onOpen={open}
                    />
                  </li>
                );
              })}
            </ol>
            <p className="mt-3 border-t border-border/70 ps-3 pt-3 pb-1 text-xs font-medium text-muted-foreground">{t("strategies.wizard.optional")}</p>
            <ul className="flex flex-col gap-0.5">
              {OPTIONAL_GROUPS.map((key) => {
                const { invalid, changed, status } = statusOf(key);
                return (
                  <li key={key}>
                    <RailButton section={key} text={t(SECTIONS[key].label)} status={status} current={section === key} onOpen={open}>
                      {invalid ? (
                        <CircleAlertIcon aria-hidden="true" className="size-4 shrink-0 text-destructive" />
                      ) : changed ? (
                        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
                      ) : null}
                    </RailButton>
                  </li>
                );
              })}
            </ul>
          </nav>
        ) : (
          <nav
            aria-label={t("strategies.form.sections")}
            className="flex flex-col gap-0.5 py-0.5 [@media(min-height:43rem)]:sticky [@media(min-height:43rem)]:top-0"
          >
            <ul className="flex flex-col gap-0.5">
              {sectionKeys.map((key) => {
                const { icon: Icon, label: labelKey } = SECTIONS[key];
                const text = t(labelKey);
                const { invalid, changed, status } = statusOf(key);
                return (
                  <li key={key}>
                    <RailButton
                      section={key}
                      text={text}
                      status={status}
                      current={section === key}
                      mark={<Icon aria-hidden="true" className="size-[18px] shrink-0" />}
                      onOpen={open}
                    >
                      {invalid ? (
                        <CircleAlertIcon aria-hidden="true" className="size-4 shrink-0 text-destructive" />
                      ) : changed ? (
                        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
                      ) : null}
                    </RailButton>
                  </li>
                );
              })}
            </ul>
          </nav>
        )}
      </aside>
      <section
        ref={panel}
        id={panelId}
        data-strategy-settings-panel=""
        tabIndex={-1}
        aria-label={label}
        className="flex min-w-0 flex-col gap-4 outline-none md:ps-1"
      >
        {notice}
        {position && (
          // Over the step's title; a phone shows the same count over the step select instead.
          <span className="-mb-3 hidden text-xs font-medium tracking-wide text-muted-foreground uppercase tabular-nums md:block">
            {t("strategies.wizard.stepOf", position)}
          </span>
        )}
        <SettingsPanelBody section={section} label={label} onOpen={open} {...props} />
        {resetGroup && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {resetGroup && <HelpLink topic="strategy-settings" label="help.aboutSettings" />}
            {canReset && (
              <Button type="button" size="sm" variant="ghost" onClick={() => reset(resetGroup)}>
                <RotateCcwIcon data-icon="inline-start" />
                {t("strategies.settings.reset")}
              </Button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

/** One entry of the rail: `mark` before the title (an icon or a step number), `children` after it (the edited or error mark). */
function RailButton({
  section,
  text,
  status,
  current,
  mark,
  onOpen,
  children,
}: {
  section: StrategySettingsSection;
  text: string;
  status: string | null;
  current: boolean;
  mark?: ReactNode;
  onOpen: (key: StrategySettingsSection) => void;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      value={section}
      aria-controls="strategy-settings-panel"
      aria-current={current ? "true" : undefined}
      aria-label={status ? `${text}, ${status}` : text}
      onClick={() => onOpen(section)}
      className={cn(
        "relative flex min-h-10 w-full items-center gap-3 rounded-md ps-3 pe-1 text-start text-sm wrap-anywhere outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50",
        current && "font-semibold text-link before:absolute before:inset-y-2 before:start-0 before:w-0.5 before:rounded-full before:bg-primary",
      )}
    >
      {mark}
      <span className="min-w-0 flex-1">{text}</span>
      {children}
    </button>
  );
}

/** A step's number in a circle: filled while open, a check once done, the alert mark while it holds an error. */
function StepMark({ n, state }: { n: number; state: StepState }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums",
        state === "current" && "border-primary bg-primary text-primary-foreground",
        state === "done" && "border-primary/40 text-primary",
        state === "invalid" && "border-destructive/50 text-destructive",
        state === "todo" && "border-border text-muted-foreground",
      )}
    >
      {state === "done" ? <CheckIcon className="size-3.5" /> : state === "invalid" ? <CircleAlertIcon className="size-3.5" /> : n}
    </span>
  );
}

/** "Step 2 of 6" and a bar, over the step select on a phone. */
function StepProgress({ step, total }: { step: number; total: number }) {
  const t = useT();
  const text = t("strategies.wizard.stepOf", { step, total });
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground tabular-nums">{text}</span>
      <Progress value={(step / total) * 100} aria-label={text} />
    </div>
  );
}

function SettingsPanelBody({
  section,
  label,
  onOpen,
  ...props
}: StrategyFieldsProps & {
  strategy?: Strategy;
  section: StrategySettingsSection;
  label: string;
  onOpen: (key: StrategySettingsSection) => void;
}) {
  const t = useT();
  const { draft, errors, baskets, chain, onChange, stocks, stockWaits } = props;
  const fields = { draft, errors, onChange };
  let body: ReactNode;
  switch (section) {
    case "review":
      body = <StrategyReview {...props} onOpen={onOpen} />;
      break;
    case "source":
      return (
        <>
          <StepSource {...props} chains={props.newAddressChains} panel />
          {props.strategy && <LaneTransfersSwitch strategy={props.strategy} baskets={props.baskets} />}
          {props.canChooseAddress && (
            <div className="flex items-center justify-between gap-4 border-t border-border/70 pt-4">
              <FieldLabel htmlFor="s-enabled">{t("strategies.fields.startCollecting")}</FieldLabel>
              <Switch id="s-enabled" checked={draft.enabled} onCheckedChange={(enabled) => onChange({ enabled })} />
            </div>
          )}
        </>
      );
    case "allocation":
      return <StepAllocation {...fields} chain={chain} baskets={baskets} sends={props.strategy?.laneTransfers !== true} creating={!props.strategy} />;
    case "timing":
      return (
        <>
          <StepTiming draft={draft} onChange={onChange}>
            <div className="flex flex-col gap-4 border-t border-border/70 pt-4">
              <ScheduleFields {...fields} />
            </div>
          </StepTiming>
          {(stocks.hasStocks || SECTION_FIELDS.stocks.some((field) => errors[field])) && (
            <div className="border-t border-border/70 pt-4">
              <StepStocks {...fields} stocks={stocks} waits={stockWaits ?? []} />
            </div>
          )}
        </>
      );
    case "destination":
      return (
        <>
          <StepDestination {...fields} chain={chain} families={props.families} />
          {draft.destMode === "forward" && (
            <div className="flex flex-col gap-4 border-t border-border/70 pt-4">
              <DeliveryFields draft={draft} onChange={onChange} />
            </div>
          )}
        </>
      );
    case "general":
      body = <StrategyNameField {...fields} baskets={baskets} />;
      break;
    case "costs":
      body = (
        <>
          <FeeLevelField draft={draft} onChange={onChange} />
          <CostFields {...fields} chain={chain} />
        </>
      );
      break;
    case "batch":
      body = <BatchFields {...fields} />;
      break;
    case "protection":
      body = <ProtectionFields {...fields} stocks={stocks} chain={chain} />;
      break;
    case "venue":
      body = <VenueFields draft={draft} chain={chain} onChange={onChange} />;
      break;
    case "limits":
      body = <LimitFields {...fields} />;
      break;
  }
  return (
    <>
      <h3 className="text-xl leading-snug font-semibold tracking-tight">{label}</h3>
      {body}
    </>
  );
}
