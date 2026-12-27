import type { ReactNode } from "react";
import { Link } from "react-router";
import { ArrowLeftIcon } from "lucide-react";
import { segment, SegmentedIndicator, segmentedTrack } from "@/components/ui/segmented-control";
import { cn } from "@/lib/utils";

export interface SubNavItem {
  to: string;
  label: string;
  active: boolean;
}

/** The views of a page as a switch, each one a link, so it can be opened on its own. */
export function SubNav({ items, label, className }: { items: SubNavItem[]; label: string; className?: string }) {
  return (
    <nav aria-label={label} className={cn(segmentedTrack(), className)}>
      <SegmentedIndicator />
      {items.map(({ to, label: text, active }) => (
        <Link key={to} to={to} aria-current={active ? "page" : undefined} className={cn(segment({ width: "full" }), "sm:px-4 focus-visible:bg-foreground/8")}>
          {text}
        </Link>
      ))}
    </nav>
  );
}

/**
 * The head of a page one level below a tab: the way back, then the title with one muted line under it, and the page action
 * at the right end of the title's line.
 */
export function PageHeader({
  title,
  description,
  back,
  action,
}: {
  title: string;
  description?: string;
  back: { to: string; label: string };
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3">
      <Link
        to={back.to}
        className="inline-flex w-fit items-center gap-1.5 rounded-lg py-1 pr-2 text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:bg-foreground/10"
      >
        <ArrowLeftIcon className="size-4" aria-hidden="true" />
        {back.label}
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-2xl leading-tight font-semibold tracking-tight text-balance md:text-[1.75rem]">{title}</h1>
          {description && <p className="text-sm text-muted-foreground md:text-base">{description}</p>}
        </div>
        {action && <div className="flex shrink-0 items-center gap-2 max-sm:w-full max-sm:justify-end">{action}</div>}
      </div>
    </div>
  );
}

/** Screen-reader heading; the visible title is the active tab. */
export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className="sr-only">{children}</h1>;
}
