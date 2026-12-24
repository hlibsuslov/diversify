import { Link, useOutletContext } from "react-router";
import { ChevronRightIcon, CircleAlertIcon, CircleDashedIcon, OctagonAlertIcon, TriangleAlertIcon } from "lucide-react";
import { Notice } from "@/components/common/notice";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { OverviewCards } from "./overview-cards";
import { OverviewStrip } from "./overview-strip";
import { usePageSummary } from "./page-summary";
import { SETTINGS_GROUPS, SETTINGS_PAGES, settingsPage } from "./settings-map";
import { SettingsPage, SURFACE } from "./settings-section";
import type { ShellContext } from "./settings-shell";
import { SearchButton, ToneDot } from "./settings-sidebar";
import type { AttentionItem, StatusItem } from "./settings-status";
import { useSettingsStatus } from "./use-settings-status";

/**
 * `/settings`: where things stand, read-only. What needs attention (only what the answers prove, the worst first), what could
 * not be checked, then the state of each page. On a phone it is also the index of all pages, in place of the sidebar. It asks
 * nothing of its own: every card fills in when the request its page makes anyway has answered.
 */
export default function OverviewSection() {
  const t = useT();
  const status = useSettingsStatus();
  const { openSearch } = useOutletContext<ShellContext>();
  return (
    <SettingsPage page="overview">
      <SearchButton onClick={openSearch} className="h-11 lg:hidden" />
      <OverviewStrip input={status.input} />
      {status.attention.length > 0 && <Attention items={status.attention} />}
      {status.unchecked.length > 0 && (
        <Notice
          role="alert"
          tone="warning"
          icon={CircleDashedIcon}
          title={t("common.couldNotLoad")}
          detail={t("settings.shell.unchecked.desc", { pages: status.unchecked.map((p) => t(settingsPage(p).label)).join(", ") })}
          actions={
            <Button variant="outline" onClick={status.retry}>
              {t("common.tryAgain")}
            </Button>
          }
        />
      )}
      <OverviewCards input={status.input} tones={status.tones} className="max-lg:hidden" />
      {status.hints.length > 0 && <Hints items={status.hints} />}
      <PageIndex />
    </SettingsPage>
  );
}

const SEVERITY = {
  danger: { icon: OctagonAlertIcon, className: "text-destructive" },
  warning: { icon: TriangleAlertIcon, className: "text-warning" },
} as const;

/** Faults, the worst first; each row is the way to the setting that fixes it. Not rendered at all when there are none. */
function Attention({ items }: { items: AttentionItem[] }) {
  const t = useT();
  const text = (i: AttentionItem) => (i.params?.count !== undefined ? t.plural(i.text, Number(i.params.count)) : t(i.text, i.params));
  return (
    <section aria-labelledby="settings-attention" className={cn(SURFACE, items[0]?.severity === "danger" && "ring-2 ring-destructive/60")}>
      <h2 id="settings-attention" className="flex items-center gap-2 bg-muted/40 px-4 py-2.5 text-xs font-semibold tracking-wider uppercase sm:px-5">
        <CircleAlertIcon className="size-4 text-muted-foreground" aria-hidden="true" />
        {t("settings.shell.attention.title")}
        <span className="text-muted-foreground tabular-nums">{items.length}</span>
      </h2>
      <ul>
        {items.map((i) => {
          const Icon = SEVERITY[i.severity].icon;
          return (
            <li key={i.id}>
              <Link
                to={i.to}
                className="flex min-h-12 items-center gap-3 border-t border-border/70 px-4 py-3 text-sm outline-none hover:bg-accent/40 focus-visible:bg-accent/60 sm:px-5"
              >
                <Icon className={cn("size-4 shrink-0", SEVERITY[i.severity].className)} aria-hidden="true" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">{text(i)}</span>
                  {i.detail && <span className="text-muted-foreground">{t(i.detail)}</span>}
                </span>
                <span className="shrink-0 text-sm font-medium text-link max-sm:hidden">{t(settingsPage(i.page).label)}</span>
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Optional things that are not set up: one quiet line each, not a fault. */
function Hints({ items }: { items: StatusItem[] }) {
  const t = useT();
  return (
    <ul aria-label={t("settings.shell.hints.title")} className="flex flex-col gap-1 max-lg:hidden">
      {items.map((h) => (
        <li key={h.id} className="flex items-center gap-2 px-1 text-sm text-muted-foreground">
          <ToneDot tone="hint" />
          <span>{t(h.text)}.</span>
          <Link to={h.to} className="rounded-sm font-medium text-link outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
            {t(settingsPage(h.page).label)}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The phone's way around: every page under its group, with the same short state and mark the sidebar shows. */
function PageIndex() {
  const t = useT();
  const status = useSettingsStatus();
  const summary = usePageSummary(status.input);
  return (
    <nav aria-label={t("settings.nav.label")} className="flex flex-col gap-5 lg:hidden">
      {SETTINGS_GROUPS.map((g) => (
        <div key={g.id} className="flex flex-col gap-2">
          <h2 className="px-1 text-xs font-semibold tracking-wider text-muted-foreground uppercase">{t(g.label)}</h2>
          <ul className={cn(SURFACE, "divide-y divide-border/70")}>
            {SETTINGS_PAGES.filter((p) => p.group === g.id).map((p) => {
              const Icon = p.icon;
              const tone = status.tones[p.id];
              return (
                <li key={p.id}>
                  <Link to={p.to} className="flex min-h-14 items-center gap-3 px-4 py-2.5 outline-none active:bg-accent/60 focus-visible:bg-accent/60">
                    <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-link" aria-hidden="true">
                      <Icon className="size-[1.125rem]" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="text-[0.9375rem] leading-tight font-medium">{t(p.label)}</span>
                      {/* The page's state in one line; its description only until the answer is in. Never cut short. */}
                      <span className="flex items-baseline gap-1.5 text-xs text-muted-foreground">
                        {tone && <ToneDot tone={tone} className="translate-y-px" />}
                        <span>{summary[p.id] ?? t(p.description)}</span>
                      </span>
                    </span>
                    <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
