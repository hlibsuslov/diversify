import type { ReactNode } from "react";
import { Link, NavLink } from "react-router";
import { ArrowLeftIcon, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SubNavItem {
  to: string;
  label: string;
  end?: boolean;
  icon?: LucideIcon;
}

/**
 * Secondary tabs inside a section, for example Strategies, Baskets, Tokens: plain text on the toolbar's bottom line,
 * the current one in full color with a thin bar under it. Put it in a `PageHead`, which draws that line.
 */
export function SubNav({ items, label }: { items: SubNavItem[]; label: string }) {
  return (
    <nav aria-label={label} className="-mb-px flex max-w-full gap-6 overflow-x-auto text-sm [scrollbar-width:none]">
      {items.map(({ to, label: text, end, icon: Icon }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          className={({ isActive }) =>
            cn(
              "relative inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap outline-none transition-colors",
              "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:transition-colors",
              "focus-visible:after:bg-ring",
              isActive ? "font-medium text-foreground after:bg-foreground" : "text-muted-foreground after:bg-transparent hover:text-foreground",
            )
          }
        >
          {Icon && <Icon className="size-4 opacity-70" aria-hidden="true" />}
          {text}
        </NavLink>
      ))}
    </nav>
  );
}

/** Two actions on a phone: equal halves; a long label (Ukrainian) wraps inside its half instead of overflowing it. */
const PHONE_HALVES =
  "has-[>:nth-child(2)]:max-sm:grid has-[>:nth-child(2)]:max-sm:grid-cols-2 has-[>:nth-child(2)]:max-sm:*:h-auto has-[>:nth-child(2)]:max-sm:*:min-h-control-regular has-[>:nth-child(2)]:max-sm:*:py-1.5 has-[>:nth-child(2)]:max-sm:*:leading-tight has-[>:nth-child(2)]:max-sm:*:whitespace-normal";

/**
 * The head row of a page with section tabs: tabs on the left on their hairline, the page actions at the right end of the
 * line (primary rightmost, `size="lg"`). On a phone the actions take their own row under the hairline, right-aligned, and two
 * actions become equal halves, so nothing sits between the tabs and their line.
 */
export function PageHead({ nav, actions }: { nav: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between sm:gap-6 sm:border-b">
      <div className="min-w-0 border-b sm:border-b-0">{nav}</div>
      {actions && <div className={cn("flex shrink-0 items-center justify-end gap-2 sm:pb-2", PHONE_HALVES)}>{actions}</div>}
    </div>
  );
}

/** @deprecated Use `PageHead`; kept for screens not yet moved to it. */
export function Toolbar({ nav, children, tabs = false }: { nav?: ReactNode; children?: ReactNode; tabs?: boolean }) {
  return (
    <div className={cn("flex flex-wrap justify-between gap-3", tabs ? "items-end border-b" : "items-center")}>
      {nav}
      {children && <div className={cn("ml-auto flex flex-wrap items-center gap-2", tabs && "pb-2")}>{children}</div>}
    </div>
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
