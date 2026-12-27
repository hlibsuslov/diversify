import { createContext, Suspense, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { NavLink, Outlet, useLocation } from "react-router";
import { RepeatIcon, SearchIcon, ShoppingBasketIcon } from "lucide-react";
import { PageBoundary } from "@/components/common/page-boundary";
import { LoadingRows } from "@/components/common/states";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SectionMascot } from "./section-mascot";

const ActionSlot = createContext<HTMLElement | null>(null);

/**
 * Strategies, Baskets, Tokens: one section, one toolbar that stays while its pages change, so the chosen segment slides and
 * nothing jumps. Strategies and Baskets are the two modes of work; Tokens is a tool beside them. Each page puts its own action
 * in the toolbar with `SectionAction`.
 */
export function StrategiesSection() {
  const { pathname } = useLocation();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <div className="-mt-1 flex w-full min-w-0 flex-col gap-4 md:-mt-4 md:gap-6">
      {/* As wide as its container allows: one row with the modes in its true centre, else the modes over Tokens and the action. */}
      <div className="@container">
        <div className="relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-3 @2xl:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
          <SectionNav />
          <div ref={setSlot} className="flex min-h-11 items-center justify-end gap-2 @2xl:col-start-3 @2xl:row-start-1" />
          <SectionMascot />
        </div>
      </div>
      <ActionSlot value={slot}>
        <PageBoundary at={pathname}>
          <Suspense fallback={<LoadingRows rows={8} />}>
            <Outlet />
          </Suspense>
        </PageBoundary>
      </ActionSlot>
    </div>
  );
}

/** The page's own action, shown at the end of the section's toolbar. */
export function SectionAction({ children }: { children: ReactNode }) {
  const slot = useContext(ActionSlot);
  return slot && createPortal(children, slot);
}

const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-ring/70";

function SectionNav() {
  const t = useT();
  const { pathname } = useLocation();
  const path = pathname.replace(/\/+$/, "");
  const modes = [
    { to: "/strategies", label: t("strategies.nav.strategies"), icon: RepeatIcon },
    { to: "/strategies/baskets", label: t("strategies.nav.baskets"), icon: ShoppingBasketIcon },
  ];
  const chosen = modes.findIndex((m) => m.to === path);
  return (
    // The nav is only a name for its links: they are laid out by the toolbar's grid.
    <nav aria-label={t("strategies.nav.label")} className="contents">
      <div className="relative isolate col-span-2 grid h-[46px] w-full max-w-[360px] grid-cols-2 justify-self-center rounded-[15px] bg-foreground/6 p-1 @2xl:col-span-1 @2xl:col-start-2 @2xl:row-start-1 @2xl:w-80">
        {/* The transparent outline is drawn by forced-colors mode, which drops the fill. */}
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-y-1 left-1 -z-10 w-[calc(50%-4px)] rounded-[11px] bg-card shadow-[0_1px_3px_rgb(15_23_42/0.08),0_2px_6px_rgb(15_23_42/0.04)] outline -outline-offset-1 outline-transparent transition-[transform,opacity] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none dark:bg-foreground/14 dark:shadow-none",
            chosen === 1 && "translate-x-full",
            chosen === -1 && "opacity-0",
          )}
        />
        {modes.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            end
            className={({ isActive }) =>
              cn(
                "inline-flex min-w-0 items-center justify-center gap-[7px] rounded-[11px] text-[15px] whitespace-nowrap transition-colors duration-200",
                // The hit area is the whole height of the track.
                "relative after:absolute after:inset-x-0 after:-inset-y-1",
                FOCUS,
                isActive ? "font-semibold text-foreground" : "font-medium text-muted-foreground hover:text-foreground",
              )
            }
          >
            <Icon className="size-[17px] shrink-0 max-[340px]:hidden" strokeWidth={1.9} aria-hidden="true" />
            {/* The bold name keeps its room when it is not bold, so the icon stays put as the choice changes. */}
            <span className="grid">
              {label}
              <span aria-hidden="true" className="invisible h-0 overflow-hidden font-semibold">
                {label}
              </span>
            </span>
          </NavLink>
        ))}
      </div>
      <NavLink
        to="/strategies/tokens"
        className={({ isActive }) =>
          cn(
            "-ml-2.5 inline-flex h-11 min-w-11 items-center gap-1.5 justify-self-start rounded-xl px-2.5 text-[15px] whitespace-nowrap transition-colors duration-150 @2xl:col-start-1 @2xl:row-start-1",
            FOCUS,
            isActive ? "bg-primary/8 text-link" : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
          )
        }
      >
        <SearchIcon className="size-[18px] shrink-0" strokeWidth={1.8} aria-hidden="true" />
        {t("strategies.nav.tokens")}
      </NavLink>
    </nav>
  );
}
