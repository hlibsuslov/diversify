import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { SettingsPageDef } from "./settings-map";

/** The element a hash names: `#limits`, `#provider-rpc%3Aethereum`, and `#connect=BCDF-GHJK` (a code after the section's id). */
function hashTarget(hash: string): HTMLElement | null {
  if (hash.length < 2) return null;
  let id = hash.slice(1);
  try {
    id = decodeURIComponent(id);
  } catch {
    // Not an encoded id: use it as written.
  }
  return document.getElementById(id) ?? document.getElementById(id.split("=")[0] ?? "");
}

/**
 * Scrolls to the section the address names. Pages load lazily and their sections appear when the data does, so it waits for
 * the element (a few seconds at most) instead of each page doing it for itself.
 */
export function useHashScroll() {
  const { pathname, hash } = useLocation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the page is part of the address
  useEffect(() => {
    if (hash.length < 2) return;
    let frame = 0;
    const until = performance.now() + 4000;
    const look = () => {
      const el = hashTarget(hash);
      if (el) return el.scrollIntoView({ block: "start" });
      if (performance.now() < until) frame = requestAnimationFrame(look);
    };
    frame = requestAnimationFrame(look);
    return () => cancelAnimationFrame(frame);
  }, [pathname, hash]);
}

/** The sections of the page that are on screen now (some depend on the sign-in mode or on data), and the one being read. */
function useSections(page: SettingsPageDef): { present: readonly string[]; current: string | null } {
  const [present, setPresent] = useState<readonly string[]>([]);
  const [current, setCurrent] = useState<string | null>(null);

  useEffect(() => {
    const root = document.querySelector("[data-settings-content]");
    if (!root) return;
    const read = () => {
      const ids = page.sections.filter((s) => document.getElementById(s.id)).map((s) => s.id);
      setPresent((prev) => (prev.join() === ids.join() ? prev : ids));
      // The last section whose top has passed under the header; near the end of the page, the last one.
      let now: string | null = ids[0] ?? null;
      for (const id of ids) if ((document.getElementById(id)?.getBoundingClientRect().top ?? Infinity) <= 140) now = id;
      if (ids.length > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) now = ids[ids.length - 1] ?? now;
      setCurrent(now);
    };
    read();
    const observer = new MutationObserver(read);
    observer.observe(root, { childList: true, subtree: true });
    window.addEventListener("scroll", read, { passive: true });
    window.addEventListener("resize", read);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", read);
      window.removeEventListener("resize", read);
    };
  }, [page]);

  return { present, current };
}

/** "On this page": the sections of a long page, the one in view marked. Wide screens only; a page of one section has none. */
export function PageRail({ page }: { page: SettingsPageDef }) {
  const t = useT();
  const { search } = useLocation();
  const { present, current } = useSections(page);
  if (present.length < 2) return <div className="hidden xl:block" />;
  return (
    <nav
      aria-label={t("settings.shell.rail")}
      className="sticky top-24 hidden max-h-[calc(100dvh-8rem)] self-start overflow-y-auto pt-16 text-[0.8125rem] xl:block"
    >
      <p className="pb-2 pl-3 text-[0.6875rem] font-semibold tracking-wider text-muted-foreground uppercase">{t("settings.shell.rail")}</p>
      <ul className="flex flex-col">
        {page.sections
          .filter((s) => present.includes(s.id))
          .map((s) => (
            <li key={s.id}>
              <Link
                to={{ search, hash: `#${s.id}` }}
                aria-current={current === s.id ? "location" : undefined}
                onClick={() => document.getElementById(s.id)?.scrollIntoView({ block: "start" })}
                className={cn(
                  "block border-l-2 py-1.5 pr-2 pl-3 leading-snug outline-none transition-colors focus-visible:bg-accent/60",
                  current === s.id ? "border-primary font-medium text-foreground" : "border-border text-muted-foreground hover:text-foreground",
                )}
              >
                {t(s.label)}
              </Link>
            </li>
          ))}
      </ul>
    </nav>
  );
}
