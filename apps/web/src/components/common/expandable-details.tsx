import type { ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Details on request: a quiet summary line that opens what is behind it. Native <details>, so it works without script, with the
 * keyboard and with a screen reader; the opening glides where the browser can animate it (see .details-glide in index.css).
 */
export function ExpandableDetails({
  summary,
  aside,
  children,
  defaultOpen = false,
  className,
  summaryClassName,
  contentClassName,
}: {
  summary: ReactNode;
  /** Something on the right of the summary line, such as a count. */
  aside?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  summaryClassName?: string;
  contentClassName?: string;
}) {
  return (
    <details open={defaultOpen} className={cn("details-glide group/details", className)}>
      <summary
        className={cn(
          "flex cursor-pointer list-none items-center gap-1.5 rounded-md text-sm text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden",
          summaryClassName,
        )}
      >
        <span className="min-w-0 flex-1">{summary}</span>
        {aside}
        <ChevronDownIcon
          aria-hidden="true"
          className="size-4 shrink-0 transition-transform duration-200 group-open/details:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <div className={cn("pt-3", contentClassName)}>{children}</div>
    </details>
  );
}
