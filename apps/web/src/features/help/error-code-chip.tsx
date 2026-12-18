import { Link, useLocation } from "react-router";
import { useLocale, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { errorCodeText } from "./error-code-text";

/** A failure's public code (DVF-BUY-001) next to its text: opens what it means and what to do on the help page. */
export function ErrorCodeChip({ code, className }: { code: string; className?: string }) {
  const t = useT();
  const { locale } = useLocale();
  const { pathname, search, hash } = useLocation();
  const title = errorCodeText(code, locale).title;
  return (
    <Link
      to={`/help/errors#${code}`}
      state={{ from: pathname + search + hash }}
      title={title}
      aria-label={`${t("help.errors.open", { code })}: ${title}`}
      className={cn(
        "inline-flex h-5 shrink-0 items-center rounded-md border border-current/25 px-1.5 font-mono text-[0.6875rem] leading-none tracking-tight whitespace-nowrap outline-none hover:border-current/60 focus-visible:ring-2 focus-visible:ring-ring/60",
        className,
      )}
    >
      {code}
    </Link>
  );
}
