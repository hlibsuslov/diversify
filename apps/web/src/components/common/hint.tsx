import type { ReactNode } from "react";
import { InfoIcon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { GlossaryTerm } from "@/lib/glossary";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** A term in running text with its plain-language definition on hover or focus. */
export function Hint({ term, children, className }: { term: GlossaryTerm; children: ReactNode; className?: string }) {
  const t = useT();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className={cn(
            "cursor-help rounded-sm underline decoration-muted-foreground/60 decoration-dotted underline-offset-4 outline-none focus-visible:bg-accent",
            className,
          )}
        >
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64 text-left leading-snug">{t(`glossary.${term}`)}</TooltipContent>
    </Tooltip>
  );
}

/** A small info icon next to a label, for terms that need a definition without cluttering the form. */
export function InfoHint({ term, label }: { term: GlossaryTerm; label?: string }) {
  const t = useT();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label ?? t("common.whatIsThis", { text: t(`glossary.${term}`) })}
          className="inline-flex size-4 items-center justify-center rounded-full text-muted-foreground outline-none hover:text-foreground focus-visible:bg-accent"
        >
          <InfoIcon className="size-3.5" aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-64 text-left leading-snug">{t(`glossary.${term}`)}</TooltipContent>
    </Tooltip>
  );
}
