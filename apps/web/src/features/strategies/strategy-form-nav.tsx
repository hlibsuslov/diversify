import { CircleAlertIcon } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { FORM_SECTIONS, type FormSection, type SectionMark } from "./settings-form-model";

/** The id of a group's element in the form, which the section list scrolls to. */
export const sectionId = (section: FormSection) => `strategy-section-${section}`;

const LABEL = {
  name: "strategies.advanced.name",
  source: "strategies.source.title",
  allocation: "strategies.allocation.title",
  timing: "strategies.timing.label",
  fee: "strategies.fee.label",
  destination: "strategies.destination.title",
  advanced: "strategies.advanced.title",
} as const;

/**
 * The groups of the settings form as a list of links: a rail beside the form on wide screens, a row of chips above it on narrow
 * ones. A dot marks a group with unsaved edits, an alert icon one with an error; the link's name says both in words.
 */
export function StrategyFormNav({
  marks,
  orientation,
  onJump,
  className,
}: {
  marks: Record<FormSection, SectionMark>;
  orientation: "vertical" | "horizontal";
  onJump: (section: FormSection) => void;
  className?: string;
}) {
  const t = useT();
  const vertical = orientation === "vertical";
  return (
    <nav aria-label={t("strategies.form.sections")} className={className}>
      <ul className={cn(vertical ? "flex flex-col gap-0.5" : "flex gap-1.5 overflow-x-auto [scrollbar-width:none]")}>
        {FORM_SECTIONS.map((section) => {
          const { changed, invalid } = marks[section];
          const label = t(LABEL[section]);
          const state = invalid ? t("strategies.form.hasError") : changed ? t("strategies.form.edited") : null;
          return (
            <li key={section} className="shrink-0">
              <a
                href={`#${sectionId(section)}`}
                aria-label={state ? `${label}, ${state}` : label}
                onClick={(e) => {
                  e.preventDefault();
                  onJump(section);
                }}
                className={cn(
                  "flex items-center gap-2 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60",
                  vertical
                    ? "min-h-control-compact rounded-lg px-3 text-muted-foreground hover:bg-muted hover:text-foreground"
                    : "h-control-compact rounded-full border bg-background px-3 whitespace-nowrap text-muted-foreground hover:text-foreground",
                  invalid && "text-destructive hover:text-destructive",
                )}
              >
                <span className={cn(vertical && "min-w-0 flex-1 truncate")}>{label}</span>
                {invalid ? (
                  <CircleAlertIcon className="size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  changed && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
                )}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
