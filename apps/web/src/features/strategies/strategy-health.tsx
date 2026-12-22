import { errorCodeInfo, errorCodePath, strategyHealth } from "@diversify/shared";
import { Link } from "react-router";
import { errorCodeText } from "@/features/help/error-code-text";
import { FixList, ProblemFacts } from "@/features/help/error-fixes";
import { FAMILY_ICON } from "@/features/help/error-look";
import { useErrorReport } from "@/hooks/use-errors";
import { useLocale, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Heading } from "./strategy-ui";

/** The few problems of the last 30 days that keep coming back, each with its best fix. Nothing at all when the strategy is well. */
export function StrategyHealth({ strategyId, className }: { strategyId: string; className?: string }) {
  const t = useT();
  const { locale } = useLocale();
  const report = useErrorReport(strategyId);
  const problems = report.data ? strategyHealth(report.data, strategyId) : [];
  if (problems.length === 0) return null;
  return (
    <section aria-label={t("strategies.health.title")} data-testid="strategy-health" className={cn("flex min-w-0 flex-col gap-3", className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <Heading className="text-base text-foreground">{t("strategies.health.title")}</Heading>
        <span className="text-xs text-muted-foreground">{t("strategies.health.period")}</span>
      </div>
      <ul className="flex flex-col divide-y divide-border/70">
        {problems.map((p) => {
          const Icon = FAMILY_ICON[errorCodeInfo(p.code).family];
          return (
            <li key={p.code} data-code={p.code} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
              <div className="flex min-w-0 items-start gap-2 text-sm">
                <Icon className={cn("mt-0.5 size-4 shrink-0", p.resolved ? "text-muted-foreground" : "text-warning")} aria-hidden="true" />
                <div className="flex min-w-0 flex-col gap-0.5">
                  <p className="flex flex-wrap items-baseline gap-x-1.5">
                    <Link to={errorCodePath(p.code)} className="font-medium underline-offset-4 outline-none hover:underline focus-visible:underline">
                      {errorCodeText(p.code, locale).title}
                    </Link>
                    <span className="text-muted-foreground tabular-nums">×{p.count}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    <ProblemFacts problem={p} />
                  </p>
                </div>
              </div>
              <FixList fixes={p.fixes} className="ps-6" />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
