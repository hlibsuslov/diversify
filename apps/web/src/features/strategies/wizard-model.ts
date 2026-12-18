import type { StrategySettingsSection } from "./strategy-settings-panels";

/** The numbered steps of a new strategy, in order (docs/design/strategy-wizard.md). When to buy stocks lives inside "timing". */
export const WIZARD_STEPS = ["general", "source", "allocation", "timing", "destination", "review"] as const satisfies readonly StrategySettingsSection[];

/** Tuning groups a new strategy can open but does not have to: no number, and Next from one of them goes to Review. */
export const OPTIONAL_GROUPS = ["costs", "batch", "protection", "venue", "limits"] as const satisfies readonly StrategySettingsSection[];

export type WizardStep = (typeof WIZARD_STEPS)[number];

/** Where a section sits in the steps, counted from 1; null for an optional group. */
export function wizardPosition(section: StrategySettingsSection): { step: number; total: number } | null {
  const i = (WIZARD_STEPS as readonly StrategySettingsSection[]).indexOf(section);
  return i < 0 ? null : { step: i + 1, total: WIZARD_STEPS.length };
}

/** What Back and Next open from a section. An optional group goes back to the last step before Review, and on to Review. */
export function wizardNav(section: StrategySettingsSection): { back?: WizardStep; next?: WizardStep } {
  const i = (WIZARD_STEPS as readonly StrategySettingsSection[]).indexOf(section);
  if (i < 0) return { back: WIZARD_STEPS[WIZARD_STEPS.length - 2], next: "review" };
  return { back: WIZARD_STEPS[i - 1], next: WIZARD_STEPS[i + 1] };
}

export type StepState = "current" | "invalid" | "done" | "todo";

/** A step's mark on the rail: an error wins over everything but being open; a step counts as done once seen without an error. */
export function stepState(section: StrategySettingsSection, current: StrategySettingsSection, invalid: boolean, visited: boolean): StepState {
  if (section === current) return "current";
  if (invalid) return "invalid";
  return visited ? "done" : "todo";
}
