import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router";
import { SearchIcon } from "lucide-react";
import { ErrorFamily, searchErrorCodes, type ErrorCodeInfo, type ErrorReportCode } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { Mascot } from "@/components/common/mascot";
import { Notice } from "@/components/common/notice";
import { SURFACE } from "@/features/settings/settings-section";
import { chainShortName } from "@/features/wallets/chain-names";
import { useErrorReport } from "@/hooks/use-errors";
import { formatDateTime } from "@/lib/format";
import { useLocale, useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { errorCodeText } from "./error-code-text";
import { FixList, ProblemFacts } from "./error-fixes";
import { FAMILY_ICON } from "./error-look";

const AREAS = ["BUY", "FND", "TX", "BRG", "RPC", "PRV", "GEN"] as const;
const areaOf = (code: string) => code.split("-")[1] ?? "GEN";
const ANY = "any";
/** Codes of the owner's own shown before "Show all". */
const SHOWN = 5;

/** The code a link points at (#DVF-BUY-004); a malformed hash points at nothing. */
export function codeFromHash(hash: string): string {
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return "";
  }
}

/**
 * /help/errors: find any error (its code, a word, a pasted original text), see which ones hit the owner's own strategies and what to do,
 * then the whole catalog by area. A code linked from a failure (#DVF-…) is scrolled to and marked.
 */
export function ErrorCodesList() {
  const t = useT();
  const { locale } = useLocale();
  const { hash } = useLocation();
  const target = codeFromHash(hash);
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState<string>(ANY);
  const report = useErrorReport();

  const searching = query.trim() !== "";
  const found = useMemo(
    () =>
      searchErrorCodes(query, (info) => {
        const text = errorCodeText(info.code, locale);
        return [text.title, text.meaning, text.action, ...(text.notes ?? [])].join(" ");
      }).filter((info) => family === ANY || info.family === family),
    [query, family, locale],
  );
  const codes = new Set(found.map((info) => info.code));
  const own = (report.data?.codes ?? []).filter((c) => codes.has(c.code));

  // The page is lazy-loaded and the owner's own section arrives above the list: the browser's own jump to #DVF-… would miss it.
  useEffect(() => {
    if (target && !report.isPending) document.getElementById(target)?.scrollIntoView({ block: "center" });
  }, [target, report.isPending]);

  const entries = (list: readonly ErrorCodeInfo[], open = false) => (
    <ul className={cn(SURFACE, "divide-y divide-border/70")}>
      {list.map((info) => (
        <Entry key={info.code} info={info} marked={info.code === target} open={open || info.code === target} />
      ))}
    </ul>
  );

  return (
    <>
      <div className="flex flex-col gap-2 sm:flex-row">
        <InputGroup className="sm:flex-1">
          <InputGroupAddon>
            <SearchIcon aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={t("help.errors.search")}
            placeholder={t("help.errors.search")}
            autoComplete="off"
            spellCheck={false}
          />
        </InputGroup>
        <Select value={family} onValueChange={setFamily}>
          <SelectTrigger className="w-full sm:w-52" aria-label={t("help.errors.family")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value={ANY}>{t("help.errors.anyFamily")}</SelectItem>
              {ErrorFamily.options.map((f) => (
                <SelectItem key={f} value={f}>
                  {t(`help.errors.families.${f}`)}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>
      {own.length > 0 && <Own codes={own} />}
      {found.length === 0 ? (
        <Notice role="status" figure={<Mascot mood="look" live="once" className="-my-1 size-16" />} title={t("help.errors.nothing")} />
      ) : searching ? (
        <section className="flex flex-col gap-2" aria-label={t("help.errors.results")}>
          <h2 role="status" className="text-base font-semibold tracking-tight">
            {t.plural("help.errors.found", found.length)}
          </h2>
          {entries(found, found.length === 1)}
        </section>
      ) : (
        AREAS.map((area) => {
          const list = found.filter((info) => areaOf(info.code) === area);
          if (list.length === 0) return null;
          return (
            <section key={area} className="flex flex-col gap-2" aria-labelledby={`errors-${area}`}>
              <h2 id={`errors-${area}`} className="text-base font-semibold tracking-tight">
                {t(`help.errors.areas.${area}` as MessageKey)}
              </h2>
              {entries(list)}
            </section>
          );
        })
      )}
    </>
  );
}

/** One catalog entry: title and code, the cause, what to do, and what else is worth knowing on request. */
function Entry({ info, marked, open }: { info: ErrorCodeInfo; marked: boolean; open: boolean }) {
  const t = useT();
  const { locale } = useLocale();
  const text = errorCodeText(info.code, locale);
  const Icon = FAMILY_ICON[info.family];
  return (
    <li id={info.code} className={cn("flex scroll-mt-24 flex-col gap-1 px-4 py-3.5 text-sm sm:px-5", marked && "bg-muted/60")}>
      <span className="flex items-start gap-2">
        <Icon className={cn("mt-0.5 size-4 shrink-0", info.retryable ? "text-warning" : "text-danger")} aria-hidden="true" />
        <span className="min-w-0 flex-1 font-medium">{text.title}</span>
        <code className="shrink-0 font-mono text-xs text-muted-foreground">{info.code}</code>
      </span>
      <span className="text-muted-foreground">{text.meaning}</span>
      <span>{text.action}</span>
      {info.retryable && <span className="text-xs text-muted-foreground">{t("help.errors.retryable")}</span>}
      {text.notes && text.notes.length > 0 && (
        <ExpandableDetails key={String(open)} summary={t("help.errors.notes")} defaultOpen={open} summaryClassName="w-fit text-xs">
          <ul className="flex list-disc flex-col gap-1 ps-4 text-muted-foreground">
            {text.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </ExpandableDetails>
      )}
    </li>
  );
}

/** The errors of the last 30 days that hit the owner's own strategies, most often first, each with what to do about it. */
function Own({ codes }: { codes: readonly ErrorReportCode[] }) {
  const t = useT();
  const { locale } = useLocale();
  const [all, setAll] = useState(false);
  const shown = all ? codes : codes.slice(0, SHOWN);
  return (
    <section className="flex flex-col gap-2" aria-labelledby="errors-own" data-testid="errors-own">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 id="errors-own" className="text-base font-semibold tracking-tight">
          {t("help.errors.own")}
        </h2>
        <span className="text-xs text-muted-foreground">{t("strategies.health.period")}</span>
      </div>
      <ul className={cn(SURFACE, "divide-y divide-border/70")}>
        {shown.map((c) => {
          const Icon = FAMILY_ICON[c.family];
          return (
            <li key={c.code} data-code={c.code} className="flex flex-col gap-3 px-4 py-3.5 text-sm sm:px-5">
              <div className="flex items-start gap-2">
                <Icon className={cn("mt-0.5 size-4 shrink-0", c.resolved ? "text-muted-foreground" : "text-warning")} aria-hidden="true" />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <p className="flex flex-wrap items-baseline gap-x-1.5">
                    <Link to={c.link} className="font-medium underline-offset-4 outline-none hover:underline focus-visible:underline">
                      {errorCodeText(c.code, locale).title}
                    </Link>
                    <span className="text-muted-foreground tabular-nums">×{c.count}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {[
                      c.chains.map(chainShortName).join(", "),
                      formatDateTime(c.lastAt),
                      t(c.resolved ? "help.errors.resolved" : "help.errors.unresolved"),
                    ].join(" · ")}
                  </p>
                </div>
                <code className="shrink-0 font-mono text-xs text-muted-foreground max-sm:hidden">{c.code}</code>
              </div>
              {c.strategies.map((s) => (
                <div key={s.strategyId ?? ""} className="flex flex-col gap-2 ps-6">
                  <p className="min-w-0 wrap-anywhere">
                    {s.strategyId === null ? t("help.errors.manual") : (s.name ?? t("help.errors.deletedStrategy"))}
                    <span className="text-muted-foreground">
                      {c.strategies.length > 1 && ` ×${s.count}`}
                      {" · "}
                      <ProblemFacts problem={s} />
                    </span>
                  </p>
                  <FixList fixes={s.fixes} />
                </div>
              ))}
            </li>
          );
        })}
      </ul>
      {codes.length > SHOWN && !all && (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => setAll(true)}>
          {t("help.errors.showAll", { n: codes.length })}
        </Button>
      )}
    </section>
  );
}
