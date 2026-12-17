import { CircleAlertIcon } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { FORM_SECTIONS, type FormSection, type SectionMark } from "./settings-form-model";

/** The id of a group's element in the form, which the summary rail scrolls to. */
export const sectionId = (section: FormSection) => `strategy-section-${section}`;

const LABEL = {
  name: "strategies.advanced.name",
  source: "strategies.source.title",
  allocation: "strategies.allocation.title",
  timing: "strategies.timing.label",
  stocks: "strategies.stockPolicy.title",
  destination: "strategies.destination.title",
  fee: "strategies.fee.label",
  advanced: "strategies.advanced.title",
} as const;

/** A group's current value in a few words; `missing` when it still needs a choice (shown muted, or red once it is an error). */
export interface SummaryValue {
  text: string;
  missing?: boolean;
}

/**
 * The strategy read back, one row per group: its name and current value. Each row is a link to the group; a dot marks unsaved
 * edits and an alert icon an error, and the link's name says both in words. Beside the form on wide screens, under it on phones.
 */
export function StrategySummaryNav({
  sections = FORM_SECTIONS,
  marks,
  values,
  onJump,
  className,
}: {
  /** The groups to list; all of them when left out. */
  sections?: readonly FormSection[];
  marks: Record<FormSection, SectionMark>;
  values: Record<FormSection, SummaryValue>;
  onJump: (section: FormSection) => void;
  className?: string;
}) {
  const t = useT();
  return (
    <nav aria-label={t("strategies.form.sections")} className={cn("flex flex-col gap-1 rounded-2xl border bg-card p-2", className)}>
      <h3 className="px-3 pt-2 pb-1 text-sm font-semibold">{t("strategies.summary.label")}</h3>
      <ul className="flex flex-col">
        {sections.map((section) => {
          const { changed, invalid } = marks[section];
          const label = t(LABEL[section]);
          const value = values[section];
          const state = invalid ? t("strategies.form.hasError") : changed ? t("strategies.form.edited") : null;
          return (
            <li key={section}>
              <a
                href={`#${sectionId(section)}`}
                aria-label={state ? `${label}, ${state}` : label}
                onClick={(e) => {
                  e.preventDefault();
                  onJump(section);
                }}
                className="flex items-start gap-3 rounded-lg px-3 py-2 outline-none transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/60"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-xs text-muted-foreground">{label}</span>
                  <span
                    className={cn(
                      "line-clamp-2 text-sm leading-snug font-medium break-words",
                      value.missing && "font-normal text-muted-foreground",
                      invalid && "text-destructive",
                    )}
                  >
                    {value.text}
                  </span>
                </span>
                {invalid ? (
                  <CircleAlertIcon className="mt-1 size-3.5 shrink-0 text-destructive" aria-hidden="true" />
                ) : (
                  changed && <span aria-hidden="true" className="mt-2 size-1.5 shrink-0 rounded-full bg-primary" />
                )}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
