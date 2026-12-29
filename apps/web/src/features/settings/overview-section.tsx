import { PaletteIcon, MoonIcon, SunIcon, MonitorIcon } from "lucide-react";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { useTheme, type Theme } from "@/lib/theme";
import { MASCOT_PACES, type MascotPace, setMascotPace, useMascotPace } from "@/lib/mascot-pace";
import { Link, useOutletContext } from "react-router";
import { CircleDashedIcon, OctagonAlertIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { LOCALE_NAME, LOCALES, useLocale, useT, type Locale } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { allAnswered, verdictOf } from "./overview-model";
import { Asked, LineArrow, OverviewSheet } from "./overview-sheet";
import { usePageSummary } from "./page-summary";
import { SETTINGS_GROUPS, SETTINGS_PAGES, settingsPage } from "./settings-map";
import { SettingsPage } from "./settings-section";
import type { ShellContext } from "./settings-shell";
import { SearchButton } from "./settings-sidebar";
import type { AttentionItem, StatusInput } from "./settings-status";
import { useSettingsStatus } from "./use-settings-status";

type Status = ReturnType<typeof useSettingsStatus>;

/**
 * `/settings`: where things stand, with browser preferences, on one flat sheet. First the answer in a sentence (do buys run), then what needs you (only what the
 * answers prove, the worst first) and what could not be checked, then how everything is set, grouped by question. On a phone it is also the index
 * of all pages, in place of the sidebar. It asks nothing of its own: every line fills in when the request its page makes anyway has answered.
 */
export default function OverviewSection() {
  const status = useSettingsStatus();
  const { openSearch } = useOutletContext<ShellContext>();
  const clear = status.attention.length === 0 && allAnswered(status.input);
  return (
    // It greets you only when nothing needs you: no cheer over a fault.
    <SettingsPage page="overview" lead={<Verdict input={status.input} clear={clear} />} {...(clear && { mood: "perk" })}>
      <AppearanceSection />
      <SearchButton onClick={openSearch} className="h-11 lg:hidden" />
      <div className="flex flex-col gap-5">
        {status.attention.length > 0 && <Attention items={status.attention} />}
        {status.unchecked.length > 0 && <Unchecked status={status} />}
        <OverviewSheet input={status.input} />
        <PageIndex status={status} />
      </div>
    </SettingsPage>
  );
}

function Verdict({ input, clear }: { input: StatusInput; clear: boolean }) {
  const t = useT();
  const verdict = verdictOf(input);
  if (verdict === "loading") return <Skeleton className="my-1 h-5 w-64 max-w-full" role="status" aria-label={t("settings.loading")} />;
  return (
    <p className="text-base text-pretty md:text-lg">
      <span className={cn("font-medium", verdict === "stopped" && "text-destructive", verdict === "locked" && "text-warning")}>
        {t(`settings.shell.verdict.${verdict}`)}
      </span>{" "}
      {clear && <span className="text-muted-foreground">{t("settings.shell.verdict.clear")}</span>}
    </p>
  );
}

const SEVERITY = {
  danger: { icon: OctagonAlertIcon, className: "text-destructive" },
  warning: { icon: TriangleAlertIcon, className: "text-warning" },
} as const;

const EXCEPTION = "-mx-3 flex items-start gap-3 rounded-lg px-3 py-2.5 text-sm";

/** A date in a sentence is not broken at its hyphens. */
const whole = (text: string) =>
  text.split(/(\d{4}-\d{2}-\d{2})/).map((part, i) =>
    i % 2 ? (
      <span key={part} className="whitespace-nowrap">
        {part}
      </span>
    ) : (
      part
    ),
  );

/** Faults, the worst first; each line is the way to the setting that fixes it. Not rendered at all when there are none. */
function Attention({ items }: { items: AttentionItem[] }) {
  const t = useT();
  const text = (i: AttentionItem) => whole(i.params?.count !== undefined ? t.plural(i.text, Number(i.params.count)) : t(i.text, i.params));
  return (
    <Asked
      label={t("settings.shell.attention.title")}
      title={
        <>
          {t("settings.shell.attention.title")} <span className="font-normal text-muted-foreground tabular-nums">{items.length}</span>
        </>
      }
    >
      <ul>
        {items.map((i) => {
          const Icon = SEVERITY[i.severity].icon;
          return (
            <li key={i.id}>
              <Link to={i.to} className={cn(EXCEPTION, "group/line min-h-11 outline-none transition-colors hover:bg-accent/50 focus-visible:bg-accent")}>
                <Icon className={cn("mt-0.5 size-4 shrink-0", SEVERITY[i.severity].className)} aria-hidden="true" />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium text-pretty">{text(i)}</span>
                  {i.detail && <span className="text-muted-foreground">{t(i.detail)}</span>}
                </span>
                <span className="shrink-0 font-medium text-link max-sm:hidden">{t(settingsPage(i.page).label)}</span>
                <LineArrow className="sm:hidden" />
              </Link>
            </li>
          );
        })}
      </ul>
    </Asked>
  );
}

/** Requests without an answer: said, never taken for "fine". */
function Unchecked({ status }: { status: Status }) {
  const t = useT();
  return (
    <Asked role="alert" title={t("common.couldNotLoad")} label={t("common.couldNotLoad")}>
      <div className={cn(EXCEPTION, "flex-wrap")}>
        <CircleDashedIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
        <p className="min-w-0 flex-1 basis-48">
          {t("settings.shell.unchecked.desc", { pages: status.unchecked.map((p) => t(settingsPage(p).label)).join(", ") })}
        </p>
        <Button variant="outline" onClick={status.retry}>
          {t("common.tryAgain")}
        </Button>
      </div>
    </Asked>
  );
}

const TONE_TEXT = { danger: "text-destructive", warning: "text-warning", unchecked: "" } as const;

/** The phone's way around: every page under its group, with its state in a line. */
function PageIndex({ status }: { status: Status }) {
  const t = useT();
  const summary = usePageSummary(status.input);
  return (
    <nav aria-label={t("settings.nav.label")} className="flex flex-col gap-5 lg:hidden">
      {SETTINGS_GROUPS.map((g) => (
        <Asked key={g.id} title={t(g.label)} label={t(g.label)}>
          <ul>
            {SETTINGS_PAGES.filter((p) => p.group === g.id).map((p) => {
              const Icon = p.icon;
              const tone = status.tones[p.id];
              return (
                <li key={p.id}>
                  <Link
                    to={p.to}
                    className="group/line -mx-3 flex min-h-14 items-center gap-3 rounded-lg px-3 py-2 outline-none active:bg-accent focus-visible:bg-accent"
                  >
                    <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="text-[0.9375rem] leading-tight font-medium">{t(p.label)}</span>
                      {/* The page's state in one line; its description only until the answer is in. Never cut short. */}
                      <span className="text-xs text-muted-foreground">
                        {tone && tone !== "hint" && <span className={cn("font-medium", TONE_TEXT[tone])}>{t(`settings.shell.tone.${tone}`)} · </span>}
                        {summary[p.id] ?? (p.description && t(p.description))}
                      </span>
                    </span>
                    <LineArrow />
                  </Link>
                </li>
              );
            })}
          </ul>
        </Asked>
      ))}
    </nav>
  );
}

const THEMES = [
  ["light", SunIcon],
  ["dark", MoonIcon],
  ["system", MonitorIcon],
] as const;

function AppearanceSection() {
  const t = useT();
  const { theme, setTheme } = useTheme();
  const { locale, setLocale } = useLocale();
  const pace = useMascotPace();
  const mobileTrack = "max-sm:w-[60%] max-sm:[&>button]:h-9 max-sm:[&>button]:flex-1 max-sm:[&>button]:px-1";
  return (
    <section
      id="appearance"
      aria-label={t("settings.account.appearanceTitle")}
      className="scroll-mt-24 rounded-xl bg-card px-3 ring-1 ring-foreground/10 max-sm:divide-y sm:flex sm:flex-wrap sm:items-center sm:gap-x-6 sm:gap-y-2 sm:rounded-none sm:bg-transparent sm:px-0 sm:ring-0"
    >
      <div className="flex w-full items-center justify-between gap-2 max-sm:py-2 sm:w-auto" title={t("settings.account.themeHelp")}>
        <span className="text-sm text-muted-foreground">{t("theme.title")}</span>
        <SegmentedControl className={mobileTrack} aria-label={t("theme.title")} value={theme} onValueChange={(v) => setTheme(v as Theme)} size="sm">
          {THEMES.map(([value, Icon]) => (
            <SegmentedControlItem key={value} value={value} aria-label={t(`theme.${value}`)} title={t(`theme.${value}`)} className="px-2">
              <Icon aria-hidden="true" />
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
      <div className="flex w-full items-center justify-between gap-2 max-sm:py-2 sm:w-auto" title={t("settings.account.languageHelp")}>
        <span className="text-sm text-muted-foreground">{t("language.title")}</span>
        <SegmentedControl className={mobileTrack} aria-label={t("language.title")} value={locale} onValueChange={(v) => setLocale(v as Locale)} size="sm">
          {LOCALES.map((l) => (
            <SegmentedControlItem key={l} value={l} lang={l} aria-label={LOCALE_NAME[l]} title={LOCALE_NAME[l]}>
              {l === "uk" ? "УКР" : "EN"}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
      <div className="flex w-full items-center justify-between gap-2 max-sm:py-2 sm:w-auto" title={t("settings.account.mascotHelp")}>
        <span className="text-sm text-muted-foreground">{t("mascot.title")}</span>
        <SegmentedControl className={mobileTrack} aria-label={t("mascot.title")} value={pace} onValueChange={(v) => setMascotPace(v as MascotPace)} size="sm">
          {MASCOT_PACES.map((p) => (
            <SegmentedControlItem key={p} value={p}>
              {t(`mascot.${p}`)}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
      <Link className="inline-flex items-center gap-1.5 text-sm text-link hover:underline max-sm:flex max-sm:min-h-12" to="/settings/account#palettes">
        <PaletteIcon className="size-4" aria-hidden="true" />
        {t("theme.palettes")}
        <LineArrow className="ml-auto sm:hidden" />
      </Link>
    </section>
  );
}
