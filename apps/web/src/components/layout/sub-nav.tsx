import type { ReactNode } from "react";
import { Link, NavLink } from "react-router";
import { ArrowLeftIcon, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SubNavItem {
  to: string;
  label: string;
  end?: boolean;
  icon?: LucideIcon;
  /** Set when the tab depends on more than the path (a view in the query string): the link is current exactly when this is true. */
  active?: boolean;
}

const tabClass = (isActive: boolean) =>
  cn(
    "relative inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap outline-none transition-colors",
    "after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:transition-colors",
    "focus-visible:after:bg-ring",
    isActive ? "font-medium text-foreground after:bg-foreground" : "text-muted-foreground after:bg-transparent hover:text-foreground",
  );

/**
 * Secondary tabs inside a section, for example Strategies, Baskets, Tokens: plain text on the toolbar's bottom line,
 * the current one in full color with a thin bar under it. Put it in a `Toolbar` with `tabs`, which draws that line.
 */
export function SubNav({ items, label }: { items: SubNavItem[]; label: string }) {
  return (
    <nav aria-label={label} className="-mb-px flex max-w-full gap-6 overflow-x-auto text-sm [scrollbar-width:none]">
      {items.map(({ to, label: text, end, icon: Icon, active }) => {
        const content = (
          <>
            {Icon && <Icon className="size-4 opacity-70" aria-hidden="true" />}
            {text}
          </>
        );
        return active === undefined ? (
          <NavLink key={to} to={to} end={end} className={({ isActive }) => tabClass(isActive)}>
            {content}
          </NavLink>
        ) : (
          <Link key={to} to={to} aria-current={active ? "page" : undefined} className={tabClass(active)}>
            {content}
          </Link>
        );
      })}
    </nav>
  );
}

/** Switch on the left, actions on the right. With `tabs`, the switch is a SubNav and the toolbar draws its bottom line. */
export function Toolbar({ nav, children, tabs = false }: { nav?: ReactNode; children?: ReactNode; tabs?: boolean }) {
  return (
    <div className={cn("flex flex-wrap justify-between gap-3", tabs ? "items-end border-b" : "items-center")}>
      {nav}
      {children && <div className={cn("ml-auto flex flex-wrap items-center gap-2", tabs && "pb-2")}>{children}</div>}
    </div>
  );
}

/** Visible title for a page one level below a tab, with the way back. */
export function PageHeader({ title, description, back }: { title: string; description?: string; back: { to: string; label: string } }) {
  return (
    <div className="flex flex-col gap-3">
      <Link
        to={back.to}
        className="inline-flex w-fit items-center gap-1.5 rounded-lg py-1 pr-2 text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:bg-foreground/10"
      >
        <ArrowLeftIcon className="size-4" aria-hidden="true" />
        {back.label}
      </Link>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl leading-tight font-semibold tracking-tight text-balance md:text-[1.75rem]">{title}</h1>
        {description && <p className="max-w-[52rem] text-sm text-muted-foreground md:text-base">{description}</p>}
      </div>
    </div>
  );
}

/** Screen-reader heading; the visible title is the active tab. */
export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className="sr-only">{children}</h1>;
}
