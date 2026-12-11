import type { ReactNode } from "react";
import { Link, NavLink } from "react-router";
import { ArrowLeftIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SubNavItem {
  to: string;
  label: string;
  end?: boolean;
}

/** Secondary switch inside a tab, for example Strategies, Baskets, Tokens. */
export function SubNav({ items, label }: { items: SubNavItem[]; label: string }) {
  return (
    <nav aria-label={label} className="inline-flex max-w-full overflow-x-auto rounded-lg bg-muted p-1 text-sm">
      {items.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end}
          className={({ isActive }) =>
            cn(
              "rounded-md px-3 py-1 font-medium whitespace-nowrap outline-none transition-colors focus-visible:bg-foreground/10",
              isActive ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )
          }
        >
          {item.label}
        </NavLink>
      ))}
    </nav>
  );
}

/** Switch on the left, actions on the right. */
export function Toolbar({ nav, children }: { nav?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {nav}
      {children && <div className="ml-auto flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** Visible title for a page one level below a tab, with the way back. */
export function PageHeader({ title, back }: { title: string; back: { to: string; label: string } }) {
  return (
    <div className="flex flex-col gap-3">
      <Link
        to={back.to}
        className="inline-flex w-fit items-center gap-1.5 rounded-lg py-1 pr-2 text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:bg-foreground/10"
      >
        <ArrowLeftIcon className="size-4" aria-hidden="true" />
        {back.label}
      </Link>
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
    </div>
  );
}

/** Screen-reader heading; the visible title is the active tab. */
export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className="sr-only">{children}</h1>;
}
