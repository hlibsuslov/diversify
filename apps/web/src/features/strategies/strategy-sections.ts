import {
  ArrowRightLeftIcon,
  CalendarIcon,
  CoinsIcon,
  DatabaseIcon,
  LayersIcon,
  SettingsIcon,
  ShieldIcon,
  SlidersHorizontalIcon,
  WalletIcon,
} from "lucide-react";
import type { MessageKey } from "@/lib/i18n";
import { DETAIL_FIELDS } from "./details-model";
import { SECTION_FIELDS } from "./settings-form-model";
import type { DraftErrors, StrategyDraft } from "./strategy-draft";

/** The groups of a strategy's settings: their titles, icons and the draft fields each one edits. */
export const SECTIONS = {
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
export const sectionKeys = Object.keys(SECTIONS) as SettingsGroup[];
/** The fields a section edits: Review edits none. */
export const sectionFields = (key: StrategySettingsSection): readonly (keyof StrategyDraft)[] => (key === "review" ? [] : SECTIONS[key].fields);

export function firstInvalidSettingsSection(errors: DraftErrors): SettingsGroup | undefined {
  return sectionKeys.find((key) => SECTIONS[key].fields.some((field) => Boolean(errors[field])));
}

/** A section's title. A new strategy names its first step after what it holds, the name. */
export function sectionLabel(key: StrategySettingsSection, wizard: boolean): MessageKey {
  if (key === "review") return "strategies.wizard.review";
  if (key === "general" && wizard) return "strategies.wizard.name";
  return SECTIONS[key].label;
}
