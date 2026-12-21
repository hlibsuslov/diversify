import { Link } from "react-router";
import { ArrowRightIcon } from "lucide-react";
import { fixValueText, type ErrorFixOption, type ErrorReportStrategy } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { bpsToPct, formatPct, formatUsd } from "@/lib/format";
import { type Locale, useLocale, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { fixText, localValue } from "./error-code-text";

/** At most two decimals, none when there are none: 5% and 3.85%. */
const pct = (value: number) => formatPct(value, { digits: Number.isInteger(value) ? 0 : Number.isInteger(value * 10) ? 1 : 2 });
const valueText = (value: number, unit: "bps" | "pct" | "usd" | "min" | null, locale: Locale) =>
  unit === "min" ? localValue(fixValueText(value, unit), locale) : unit === "usd" ? formatUsd(value) : pct(unit === "bps" ? bpsToPct(value) : value);

function Fix({ fix, only = false }: { fix: ErrorFixOption; only?: boolean }) {
  const t = useT();
  const { locale } = useLocale();
  const { title, tradeoff } = fixText(fix, locale);
  const s = fix.setting;
  return (
    <div data-fix={fix.id} className="flex flex-col items-start justify-between gap-2 text-sm sm:flex-row sm:gap-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{title}</span>
          {s && s.suggested !== null && (
            <span className="tabular-nums">
              {s.current !== null && `${valueText(s.current, s.unit, locale)} → `}
              {valueText(s.suggested, s.unit, locale)}
            </span>
          )}
          {fix.best && !only && <span className="text-xs text-success">{t("help.errors.best")}</span>}
        </p>
        <p className="text-muted-foreground">{tradeoff}</p>
      </div>
      {fix.href && (
        <Button asChild variant="outline" size="sm" className="shrink-0">
          <Link to={fix.href} aria-label={`${t("help.errors.openFix")}: ${title}`}>
            {t("help.errors.openFix")}
            <ArrowRightIcon data-icon="inline-end" />
          </Link>
        </Button>
      )}
    </div>
  );
}

/** What the owner can do, best first; the rest on request. Every link opens a setting or a page, nothing is changed from here. */
export function FixList({ fixes, className }: { fixes: readonly ErrorFixOption[]; className?: string }) {
  const t = useT();
  const [best, ...rest] = fixes;
  if (!best) return null;
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <Fix fix={best} only={rest.length === 0} />
      {rest.length > 0 && (
        <ExpandableDetails summary={t.plural("help.errors.otherFixes", rest.length)} summaryClassName="w-fit text-xs">
          <div className="flex flex-col gap-3">
            {rest.map((f) => (
              <Fix key={f.id} fix={f} />
            ))}
          </div>
        </ExpandableDetails>
      )}
    </div>
  );
}

/** "4.05%, limit 2%" and the tokens it happened to: the measured part of a problem in one line. */
export function ProblemFacts({ problem }: { problem: Pick<ErrorReportStrategy, "facts" | "assets"> }) {
  const t = useT();
  const { locale } = useLocale();
  const { facts, assets } = problem;
  const symbols = assets.slice(0, 3).map((a) => a.symbol ?? `${a.token.slice(0, 6)}…`);
  const more = assets.length - symbols.length;
  const parts = [
    symbols.join(", ") + (more > 0 ? ` +${more}` : ""),
    facts && facts.measured !== null && facts.allowed !== null
      ? t("help.errors.measured", { measured: valueText(facts.measured, facts.unit, locale), limit: valueText(facts.allowed, facts.unit, locale) })
      : null,
  ];
  return <>{parts.filter(Boolean).join(" · ")}</>;
}
