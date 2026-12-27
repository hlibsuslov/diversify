import type { ReactNode } from "react";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { formatDate, formatUsd } from "@/lib/format";
import { useT, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { SummaryValue } from "./key-bounds-model";

/** A key dialog's footer: the buttons alone, without the band that would set them apart from the form. */
export const QUIET_FOOTER = "mx-0 mb-0 rounded-none border-0 bg-transparent p-0";

export interface SummaryRow {
  label: string;
  value: ReactNode;
  /** Missing or wrong: has to be seen to. */
  wrong?: boolean;
}

/** Opens the block of a form and puts the focus on its first invalid field. */
export function toInvalidField(form: HTMLFormElement) {
  const details = form.querySelector("details");
  if (!details) return;
  details.open = true;
  // The content takes the focus only once it has been rendered: two frames after opening.
  requestAnimationFrame(() => requestAnimationFrame(() => details.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()));
}

/** A key's limits behind one line: closed, it lists what applies now; open, the fields that set it. */
export function BoundsBlock({ title, aside, rows, children }: { title: string; aside?: ReactNode; rows: SummaryRow[]; children: ReactNode }) {
  return (
    <div className="group/limits min-w-0 rounded-lg border px-3">
      <ExpandableDetails summary={title} aside={aside} summaryClassName="min-h-11 font-medium text-foreground">
        <div className="pb-3">{children}</div>
      </ExpandableDetails>
      <dl className="grid gap-x-6 gap-y-0.5 pb-3 text-[0.8125rem] leading-5 group-has-[details[open]]/limits:hidden sm:grid-cols-2">
        {rows.map((row) => (
          <div key={row.label} className="flex min-w-0 items-baseline justify-between gap-3">
            <dt className="shrink-0 text-muted-foreground">{row.label}</dt>
            <dd className={cn("min-w-0 truncate tabular-nums", row.wrong && "text-destructive")}>{row.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function valueText(v: SummaryValue, t: Translate): string {
  switch (v.kind) {
    case "usd":
      return formatUsd(v.usd);
    case "day":
      return formatDate(v.iso);
    case "chosen":
      return t("settings.keys.summary.chosen", { count: v.count });
    default:
      return t(`settings.keys.summary.${v.kind}`);
  }
}

/** The four bounds as rows, in the order of their fields. */
export function useBoundRows(values: Record<"strategies" | "buy" | "send" | "until", SummaryValue>): SummaryRow[] {
  const t = useT();
  return (["strategies", "until", "buy", "send"] as const).map((key) => ({
    label: t(`settings.keys.summary.${key}Label`),
    value: valueText(values[key], t),
    wrong: values[key].kind === "unset" || values[key].kind === "check",
  }));
}
