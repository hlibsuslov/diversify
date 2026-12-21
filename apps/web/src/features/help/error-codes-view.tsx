import { useEffect } from "react";
import { useLocation } from "react-router";
import { ERROR_CODES } from "@diversify/shared";
import { useLocale, useT, type MessageKey } from "@/lib/i18n";
import { SURFACE } from "@/features/settings/settings-section";
import { cn } from "@/lib/utils";
import { errorCodeText } from "./error-code-text";
import { FAMILY_ICON } from "./error-look";

const AREAS = ["BUY", "FND", "TX", "BRG", "RPC", "PRV", "GEN"] as const;
const areaOf = (code: string) => code.split("-")[1] ?? "GEN";

/** The code a link points at (#DVF-BUY-004); a malformed hash points at nothing. */
export function codeFromHash(hash: string): string {
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return "";
  }
}

/** /help/errors: every public error code, grouped by area; a code linked from a failure (#DVF-…) is scrolled to and marked. */
export function ErrorCodesList() {
  const t = useT();
  const { locale } = useLocale();
  const { hash } = useLocation();
  const target = codeFromHash(hash);

  // The page is lazy-loaded: the browser's own jump to #DVF-… happens before the list exists.
  useEffect(() => {
    if (target) document.getElementById(target)?.scrollIntoView({ block: "center" });
  }, [target]);

  return (
    <>
      {AREAS.map((area) => {
        const codes = ERROR_CODES.filter((info) => areaOf(info.code) === area);
        if (codes.length === 0) return null;
        return (
          <section key={area} className="flex flex-col gap-2" aria-labelledby={`errors-${area}`}>
            <h2 id={`errors-${area}`} className="text-base font-semibold tracking-tight">
              {t(`help.errors.areas.${area}` as MessageKey)}
            </h2>
            <ul className={cn(SURFACE, "divide-y divide-border/70")}>
              {codes.map((info) => {
                const text = errorCodeText(info.code, locale);
                const Icon = FAMILY_ICON[info.family];
                return (
                  <li
                    key={info.code}
                    id={info.code}
                    className={cn("flex scroll-mt-24 flex-col gap-1 px-4 py-3.5 text-sm sm:px-5", info.code === target && "bg-muted/60")}
                  >
                    <span className="flex items-start gap-2">
                      <Icon className={cn("mt-0.5 size-4 shrink-0", info.retryable ? "text-warning" : "text-danger")} aria-hidden="true" />
                      <span className="min-w-0 flex-1 font-medium">{text.title}</span>
                      <code className="shrink-0 font-mono text-xs text-muted-foreground">{info.code}</code>
                    </span>
                    <span className="text-muted-foreground">{text.meaning}</span>
                    <span>{text.action}</span>
                    {info.retryable && <span className="text-xs text-muted-foreground">{t("help.errors.retryable")}</span>}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </>
  );
}
