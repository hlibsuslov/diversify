import { useLayoutEffect, useRef, type ReactNode } from "react";
import {
  ArrowRightIcon,
  ArrowRightLeftIcon,
  CalendarIcon,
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
import { Switch } from "@/components/ui/switch";
import { HelpLink } from "@/features/help/help-link";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { FeeLevelField } from "./advanced-settings";
import { baselineOf, customizedKeys, DETAIL_FIELDS, type DetailKey } from "./details-model";
import { SECTION_FIELDS } from "./settings-form-model";
import { BatchFields, StepAllocation } from "./step-allocation";
import { CostFields, LimitFields, ProtectionFields, VenueFields } from "./step-costs";
import { DeliveryFields, StepDestination } from "./step-destination";
import { ScheduleFields } from "./step-schedule";
import { StepSource } from "./step-source";
import { StepTiming } from "./step-speed";
import { StepStocks } from "./step-stocks";
import type { DraftErrors, StrategyDraft } from "./strategy-draft";
import { StrategyNameField, type StrategyFieldsProps } from "./strategy-fields";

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

export type StrategySettingsSection = keyof typeof SECTIONS;
const sectionKeys = Object.keys(SECTIONS) as StrategySettingsSection[];
const RESET_GROUP: Partial<Record<StrategySettingsSection, DetailKey>> = {
  timing: "schedule",
  destination: "delivery",
  costs: "costs",
  batch: "batch",
  protection: "protection",
  venue: "venue",
  limits: "limits",
};

/** The decisions a new strategy needs, in the order "Next" walks them; the rest keep their defaults until opened. */
const CREATE_PATH: readonly StrategySettingsSection[] = ["general", "source", "allocation", "timing", "destination"];

export function firstInvalidSettingsSection(errors: DraftErrors) {
  return sectionKeys.find((key) => SECTIONS[key].fields.some((field) => Boolean(errors[field])));
}

type Props = StrategyFieldsProps & {
  section: StrategySettingsSection;
  onSectionChange: (section: StrategySettingsSection) => void;
};

/**
 * The strategy settings, one group at a time over the same draft for every group: for a saved strategy and for a new one alike. A new
 * strategy opens on its name, walks its core groups with "Next" and decides under Deposits whether it starts collecting.
 */
export function StrategySettingsPanels({ section, onSectionChange, ...props }: Props) {
  const t = useT();
  const panel = useRef<HTMLElement>(null);
  const focusSection = useRef<StrategySettingsSection | null>(null);
  const { draft, baseline, errors, notice, onChange } = props;
  const panelId = "strategy-settings-panel";
  const label = t(SECTIONS[section].label);
  const resetGroup = RESET_GROUP[section];
  const canReset = resetGroup && customizedKeys(draft).includes(resetGroup);
  const step = props.canChooseAddress ? CREATE_PATH.indexOf(section) : -1;
  const next = step >= 0 ? CREATE_PATH[step + 1] : undefined;

  useLayoutEffect(() => {
    if (focusSection.current !== section) return;
    focusSection.current = null;
    panel.current?.focus({ preventScroll: true });
  }, [section]);

  const statusOf = (key: StrategySettingsSection) => {
    const fields = SECTIONS[key].fields;
    const invalid = fields.some((field) => Boolean(errors[field]));
    const changed = fields.some((field) => JSON.stringify(draft[field]) !== JSON.stringify(baseline[field]));
    return { invalid, changed, status: invalid ? t("strategies.form.hasError") : changed ? t("strategies.form.edited") : null };
  };

  function reset(group: DetailKey) {
    const defaults = baselineOf(draft);
    const fields = DETAIL_FIELDS[group].filter((field) => field !== "feeLevel");
    panel.current?.focus();
    onChange(Object.fromEntries(fields.map((field) => [field, defaults[field]])) as Partial<StrategyDraft>);
  }

  return (
    <div className="grid min-h-full min-w-0 gap-4 md:grid-cols-[minmax(10rem,21%)_minmax(0,1fr)] md:gap-6">
      <div className="sticky top-0 z-10 self-start bg-popover py-1 md:hidden">
        <select
          aria-label={t("strategies.form.sections")}
          aria-controls={panelId}
          className="h-11 w-full appearance-none rounded-lg border bg-background ps-3 pe-9 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          value={section}
          onChange={(event) => onSectionChange(event.target.value as StrategySettingsSection)}
        >
          {sectionKeys.map((key) => {
            const { status } = statusOf(key);
            return (
              <option key={key} value={key}>
                {t(SECTIONS[key].label)}
                {status ? ` · ${status}` : ""}
              </option>
            );
          })}
        </select>
        <ChevronDownIcon aria-hidden="true" className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      </div>
      <aside className="hidden min-w-0 border-e border-border/70 pe-3 md:block">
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
                  <button
                    type="button"
                    value={key}
                    aria-controls={panelId}
                    aria-current={section === key ? "true" : undefined}
                    aria-label={status ? `${text}, ${status}` : text}
                    onClick={() => {
                      if (section === key) return;
                      focusSection.current = key;
                      onSectionChange(key);
                    }}
                    className={cn(
                      "relative flex min-h-10 w-full items-center gap-3 rounded-md ps-3 pe-1 text-start text-sm wrap-anywhere outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50",
                      section === key &&
                        "font-semibold text-link before:absolute before:inset-y-2 before:start-0 before:w-0.5 before:rounded-full before:bg-primary",
                    )}
                  >
                    <Icon aria-hidden="true" className="size-[18px] shrink-0" />
                    <span className="min-w-0 flex-1">{text}</span>
                    {invalid ? (
                      <CircleAlertIcon aria-hidden="true" className="size-4 shrink-0 text-destructive" />
                    ) : changed ? (
                      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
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
        <SettingsPanelBody section={section} label={label} {...props} />
        {(resetGroup || next) && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {resetGroup && <HelpLink topic="strategy-settings" label="help.aboutSettings" />}
            {canReset && (
              <Button type="button" size="sm" variant="ghost" onClick={() => reset(resetGroup)}>
                <RotateCcwIcon data-icon="inline-start" />
                {t("strategies.settings.reset")}
              </Button>
            )}
            {next && (
              <Button
                type="button"
                variant="outline"
                className="ms-auto"
                onClick={() => {
                  focusSection.current = next;
                  onSectionChange(next);
                }}
              >
                {t("strategies.form.next", { section: t(SECTIONS[next].label) })}
                <ArrowRightIcon data-icon="inline-end" />
              </Button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

function SettingsPanelBody({ section, label, ...props }: StrategyFieldsProps & { section: StrategySettingsSection; label: string }) {
  const t = useT();
  const { draft, errors, baskets, chain, onChange, stocks, stockWaits } = props;
  const fields = { draft, errors, onChange };
  let body: ReactNode;
  switch (section) {
    case "source":
      return (
        <>
          <StepSource {...props} chains={props.newAddressChains} panel />
          {props.canChooseAddress && (
            <div className="flex items-center justify-between gap-4 border-t border-border/70 pt-4">
              <FieldLabel htmlFor="s-enabled">{t("strategies.fields.startCollecting")}</FieldLabel>
              <Switch id="s-enabled" checked={draft.enabled} onCheckedChange={(enabled) => onChange({ enabled })} />
            </div>
          )}
        </>
      );
    case "allocation":
      return <StepAllocation {...fields} chain={chain} baskets={baskets} />;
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
      body = <ProtectionFields {...fields} />;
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
