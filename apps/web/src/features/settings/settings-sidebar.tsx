import { Link, NavLink } from "react-router";
import { CircleHelpIcon, SearchIcon } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SETTINGS_GROUPS, SETTINGS_PAGES, type SettingsPageDef, type SettingsPageId } from "./settings-map";
import type { PageTone, StatusInput } from "./settings-status";
import { useSettingsStatus } from "./use-settings-status";

const TONE_DOT: Record<PageTone, string> = {
  danger: "bg-destructive",
  warning: "bg-warning",
  hint: "bg-muted-foreground/50",
  unchecked: "border border-muted-foreground/70",
};

/** A page's mark: a dot with its meaning in words for a screen reader and on hover. Never colour alone. */
export function ToneDot({ tone, className }: { tone: PageTone; className?: string }) {
  const t = useT();
  const word = t(`settings.shell.tone.${tone}`);
  return (
    <span title={word} className={cn("inline-flex shrink-0 items-center", className)}>
      <span aria-hidden="true" className={cn("size-2 rounded-full", TONE_DOT[tone])} />
      <span className="sr-only">{word}</span>
    </span>
  );
}

/** The short state shown beside a page's name: the trading mode, cross-chain on or off, how many keys there are. */
export function usePageMeta(input: StatusInput): Partial<Record<SettingsPageId, string>> {
  const t = useT();
  const s = input.settings.state === "ok" ? input.settings.data : null;
  const keys = input.keys.state === "ok" ? input.keys.data : null;
  return {
    ...(s && { trading: s.tradingMode === "live" ? t("mode.liveTag") : t("mode.paperTag") }),
    ...(s && { crossChain: t(s.crossChain.enabled ? "settings.shell.short.on" : "settings.shell.short.off") }),
    ...(keys && keys.length > 0 && { integrations: String(keys.length) }),
  };
}

const ITEM =
  "group/item flex min-h-10 items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60";

function PageLink({ page, meta, tone }: { page: SettingsPageDef; meta?: string | undefined; tone?: PageTone | undefined }) {
  const t = useT();
  const Icon = page.icon;
  return (
    <NavLink
      to={page.to}
      end
      className={({ isActive }) =>
        cn(
          ITEM,
          isActive ? "bg-accent text-foreground shadow-[inset_2px_0_0_var(--primary)]" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
        )
      }
    >
      <Icon className="size-[1.125rem] shrink-0 group-aria-[current=page]/item:text-primary" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate leading-tight">{t(page.label)}</span>
      {meta && <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">{meta}</span>}
      {tone && <ToneDot tone={tone} />}
    </NavLink>
  );
}

/**
 * The settings sidebar of a wide screen: the search, the overview, then every page under its group, each with its short
 * state and a mark when something there needs attention. Sticks under the top bar and scrolls on its own when it is taller
 * than the window.
 */
export function SettingsSidebar({ onSearch }: { onSearch: () => void }) {
  const t = useT();
  const status = useSettingsStatus();
  const meta = usePageMeta(status.input);
  const overview = SETTINGS_PAGES.find((p) => p.group === null)!;
  return (
    <aside className="sticky top-16 hidden h-[calc(100dvh-4rem)] flex-col gap-4 self-start overflow-y-auto border-r border-border/60 py-6 pr-5 lg:flex">
      <SearchButton onClick={onSearch} />
      <nav aria-label={t("settings.nav.label")} className="flex flex-col gap-4">
        <PageLink page={overview} tone={status.attention[0]?.severity} />
        {SETTINGS_GROUPS.map((g) => (
          <div key={g.id} className="flex flex-col gap-0.5">
            <p className="px-2.5 pb-1 text-[0.6875rem] font-semibold tracking-wider text-muted-foreground uppercase">{t(g.label)}</p>
            {SETTINGS_PAGES.filter((p) => p.group === g.id).map((p) => (
              <PageLink key={p.id} page={p} meta={meta[p.id]} tone={status.tones[p.id]} />
            ))}
          </div>
        ))}
      </nav>
      <div className="mt-auto border-t border-border/60 pt-3">
        <Link to="/help" className={cn(ITEM, "text-muted-foreground hover:bg-accent/60 hover:text-foreground")}>
          <CircleHelpIcon className="size-[1.125rem] shrink-0" aria-hidden="true" />
          {t("settings.shell.help")}
        </Link>
      </div>
    </aside>
  );
}

/** Opens the search. Looks like a field, is a button: the search itself is a dialog, the same on a phone. */
export function SearchButton({ onClick, className }: { onClick: () => void; className?: string }) {
  const t = useT();
  return (
    <button
      type="button"
      onClick={onClick}
      aria-keyshortcuts="/ Control+K Meta+K"
      className={cn(
        "flex h-10 w-full shrink-0 items-center gap-2 rounded-lg border border-input bg-input/30 px-3 text-left text-sm text-muted-foreground outline-none transition-colors hover:bg-input/50 focus-visible:ring-2 focus-visible:ring-ring/60",
        className,
      )}
    >
      <SearchIcon className="size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{t("settings.shell.search.placeholder")}</span>
      <span className="hidden rounded border border-border px-1.5 font-mono text-[0.6875rem] leading-5 lg:inline">/</span>
    </button>
  );
}
