/**
 * The Settings shell: every settings page is built from these parts. Conventions for all of Settings:
 *
 * Layout
 * - `SettingsShell` (settings-shell.tsx) = the sidebar of every page on a wide screen, the search, and the one leave guard.
 *   Below lg there is no sidebar: `/settings` is the index and a page starts with the way back to it.
 * - `SettingsPage` = one reading column (46rem): the group, h1 and one line, then the cards; at xl the "On this page" rail.
 *   Its title, description and rail come from the map (settings-map.ts): a page is added there first.
 *   The mascot beside the title answers what is done on the page: a request says how in its `meta.answers` (settings-figure.tsx).
 * - The overview groups linked rows by question (overview-sheet.tsx).
 * - `SettingsSection` = a heading above the shared surface (small icon, title, optional status badge, one quiet line, an optional `action`), the
 *   rows edge to edge, and the save foot of a group saved together. No side column of explanations: a single setting does not
 *   repeat its section's description, and secondary detail goes in a `SettingsNote` or a hint, not in the row help.
 * - `SettingsGroup` = the rows of one section; `SettingsRow` = label + one-line help on the left, the control (or the action
 *   that changes this setting) on the right. An action sits in the row of the setting it changes.
 * - Status is said in words (a Badge, `ModeIndicator`), never by colour alone.
 *
 * Apply model: decide per setting, before building it, and keep it visible
 * 1. Immediate: a safe, reversible preference (theme, language, turning a risky feature OFF). Applies on change; the
 *    control stays bound to the server value and moves when the request succeeds; a failure leaves it where it was.
 * 2. Immediate after confirmation: anything that spends money, grants a permission or changes what the engine signs
 *    (live mode, a venue ON, bridging ON, back to paper). `ConfirmDialog` first, it names the current and the new state and
 *    what is affected; Cancel sends nothing; the dialog stays open and the button takes no second press while it runs.
 * 3. Group save: values that are checked and saved together (limits and gas, bridge bounds, sources). Edit freely, then
 *    `SettingsSaveBar` (Discard / Save) at the end of the group. Validation runs for the whole group, errors stand under
 *    their fields, focus goes to the first wrong one (`focusFirstInvalid`). While a bar is showing, leaving the page asks
 *    first (`useUnsavedChanges`, wired into the bar). No drafts are stored for money or secret settings.
 * Never apply anything on page load or when a page is restored.
 *
 * Writing
 * - Labels are nouns ("Daily total"), actions are verbs ("Set up key"). Sentence case. One line of help, saying what the
 *   value does and its unit, range or reset ("Per UTC day, resets at 00:00 UTC"). Say what blank and 0 mean.
 * - Don't promise what the engine does not guarantee ("used only when…", not "always picks the best").
 * - Every string through i18n (en + uk); addresses, tickers and env names stay as they are, in `font-mono`.
 */
import { formatClock } from "@/lib/format";
import { useEffect, useId, useRef, type ComponentType, type ReactNode, type SVGProps } from "react";
import { Link, useLocation } from "react-router";
import { CheckIcon, ChevronLeftIcon } from "lucide-react";
import type { Figure } from "@/components/common/mascot-play";
import { play } from "@/components/common/mascot-stage";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useUnsavedChanges } from "./leave-guard";
import { PageRail, useHashScroll } from "./page-rail";
import { useSavedAt } from "./saved-marks";
import { SettingsFigure } from "./settings-figure";
import { SETTINGS_GROUPS, settingsPage, type SettingsPageId } from "./settings-map";

type IconSource = ComponentType<SVGProps<SVGSVGElement>> | string;

/** A square tile for a line icon, or for a brand image saved under public/services (a string path). */
export function SettingsIcon({
  icon: Icon,
  size = "md",
  tone,
  className,
}: {
  icon: IconSource;
  size?: "sm" | "md" | "lg";
  tone?: "danger" | undefined;
  className?: string;
}) {
  const brand = typeof Icon === "string";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 place-items-center",
        size === "lg" ? "size-12 rounded-2xl" : size === "md" ? "size-9 rounded-lg" : "size-7 rounded-md",
        brand ? "bg-card ring-1 ring-foreground/10" : tone === "danger" ? "bg-destructive/10 text-destructive" : "bg-primary/10 text-link",
        className,
      )}
    >
      {brand ? (
        <img src={Icon} alt="" draggable={false} className={size === "lg" ? "size-7" : size === "md" ? "size-5" : "size-4"} />
      ) : (
        <Icon className={size === "lg" ? "size-6" : size === "md" ? "size-[1.125rem]" : "size-4"} />
      )}
    </span>
  );
}

/**
 * One settings page inside the shell: on a phone the way back to the index, then the group it belongs to, the title and one
 * line of description (`lead` in its place, on the overview) with the mascot beside them, the sections, and on a wide screen the "On this page"
 * rail. All but the sections comes from the map.
 */
export function SettingsPage({ page, lead, mood, children }: { page: SettingsPageId; lead?: ReactNode; mood?: Figure; children: ReactNode }) {
  const t = useT();
  const def = settingsPage(page);
  const group = SETTINGS_GROUPS.find((g) => g.id === def.group);
  const { pathname } = useLocation();
  const title = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  useHashScroll();

  // A new page from the sidebar or the search: the keyboard and a screen reader start at its title, not where the last page ended.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the address changes
  useEffect(() => {
    if (first.current) first.current = false;
    else title.current?.focus({ preventScroll: true });
  }, [pathname]);

  return (
    <div
      className={cn(
        "grid w-full min-w-0 gap-x-12",
        // The overview has no rail and is a board, not a form: it takes the width a form would leave empty.
        page === "overview" ? "grid-cols-[minmax(0,64rem)]" : "grid-cols-[minmax(0,46rem)] xl:grid-cols-[minmax(0,46rem)_12rem]",
      )}
    >
      <div className="flex w-full min-w-0 flex-col gap-6" data-settings-content>
        <header className="flex min-w-0 flex-col gap-1">
          {page !== "overview" && (
            <Link
              to="/settings"
              className="-ml-1.5 mb-2 inline-flex h-9 items-center gap-1 self-start rounded-md pr-2 pl-0.5 text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 lg:hidden"
            >
              <ChevronLeftIcon className="size-4" aria-hidden="true" />
              {t("settings.shell.back")}
            </Link>
          )}
          {group && <p className="hidden text-xs font-medium tracking-wide text-muted-foreground uppercase lg:block">{t(group.label)}</p>}
          <div className="flex items-end justify-between gap-x-4">
            <div className="flex min-w-0 flex-col gap-1">
              <h1 ref={title} tabIndex={-1} className="text-2xl leading-tight font-semibold tracking-tight text-balance outline-none md:text-[1.75rem]">
                {t(def.title ?? def.label)}
              </h1>
              {/* On a phone the first card says it again right below. */}
              {lead ?? (def.description && <p className="text-sm text-muted-foreground max-md:hidden md:text-base">{t(def.description)}</p>)}
            </div>
            <SettingsFigure mood={mood ?? def.mood} />
          </div>
        </header>
        {children}
      </div>
      {page !== "overview" && <PageRail page={def} />}
    </div>
  );
}

/**
 * One group of settings: a heading (icon, title, status, one quiet line, an optional action on its right), then its
 * rows edge to edge, then, for a group saved together, its save footer. `danger` outlines the card in red (real money).
 * Rows and panels (`SURFACE`) share one background; anything else (a skeleton, an error, a notice) gets the card's padding.
 */
export function SettingsSection({
  title,
  description,
  badge,
  icon,
  tone,
  id,
  action,
  children,
}: {
  title: ReactNode;
  description?: ReactNode | undefined;
  /** Small status next to the title, in words. */
  badge?: ReactNode | undefined;
  icon?: IconSource | undefined;
  tone?: "danger" | undefined;
  id?: string | undefined;
  /** A control that belongs to the whole section (for example "Compare routes"). */
  action?: ReactNode | undefined;
  children?: ReactNode | undefined;
}) {
  const headingId = useId();
  return (
    <section id={id} aria-labelledby={headingId} data-tone={tone} className="group/section flex min-w-0 scroll-mt-24 flex-col gap-2.5">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-1">
        <div className="flex min-w-0 flex-1 basis-52 flex-col gap-0.5 sm:basis-64">
          <h2 id={headingId} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base leading-snug font-semibold tracking-tight">
            {icon && <SectionIcon icon={icon} tone={tone} />}
            {title}
            {badge}
          </h2>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        {action && <div className="flex max-w-full flex-wrap items-center gap-2">{action}</div>}
      </header>
      <div data-card="" className={BODY}>
        {children}
      </div>
    </section>
  );
}

/** A single quiet surface per group. Section titles and actions stay on the page background. */
export const SETTINGS_SURFACE = "rounded-xl bg-card ring-1 ring-foreground/[0.065] dark:ring-foreground/10";

/** The card's body: flat children span it and are divided by hairlines; the rest sit in its padded middle column. */
const BODY = cn(
  SETTINGS_SURFACE,
  "grid min-w-0 overflow-clip grid-cols-[1rem_minmax(0,1fr)_1rem] group-data-[tone=danger]/section:ring-destructive/25 empty:hidden sm:grid-cols-[1.25rem_minmax(0,1fr)_1.25rem]",
  "[&>*]:col-start-2 [&>:not(.settings-flat)]:my-4 [&>.settings-flat]:col-span-full [&>.settings-flat]:col-start-1",
  "[&>.settings-flat:not(h3)+.settings-flat:not(h3)]:border-t [&>.settings-flat:not(h3)+.settings-flat:not(h3)]:border-border/50",
);

/** The section's icon inline with its title: a quiet marker, not a tile. */
function SectionIcon({ icon: Icon, tone }: { icon: IconSource; tone?: "danger" | undefined }) {
  if (typeof Icon === "string") return <img src={Icon} alt="" aria-hidden="true" draggable={false} className="size-5 shrink-0 rounded" />;
  return <Icon aria-hidden="true" className={cn("size-[1.125rem] shrink-0", tone === "danger" ? "text-destructive" : "text-muted-foreground")} />;
}

/** A surface of its own outside a card; inside a settings card it lies flat, edge to edge. */
export const SURFACE = cn(SETTINGS_SURFACE, "settings-flat overflow-hidden in-data-card:rounded-none in-data-card:bg-transparent in-data-card:ring-0");

/** Rows of one section in a single rounded surface, divided by hairlines. */
export function SettingsGroup({ children, className, list }: { children: ReactNode; className?: string; list?: boolean }) {
  const Tag = list ? "ul" : "div";
  return <Tag className={cn(SURFACE, "settings-rows", className)}>{children}</Tag>;
}

/** The same surface with free-form padded content (a form, a code block). */
export function SettingsPanel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn(SURFACE, "flex flex-col gap-4 p-4 sm:px-5", className)}>{children}</div>;
}

/** A small heading over a group of rows inside a card (the chains of one kind, the checks of one source). */
export function SettingsSubhead({ children }: { children: ReactNode }) {
  return (
    <h3 className="settings-flat flex items-center gap-3 px-4 pt-4 pb-0.5 text-sm font-semibold text-foreground after:h-px after:flex-1 after:bg-border/60 sm:px-5">
      {children}
    </h3>
  );
}

/**
 * One setting: label and a one-line help on the left, the control on the right.
 * On a narrow screen the control drops under the text and fills the width, unless `inline` keeps it beside it (switches, compact inputs).
 * `was` is the saved value while the field differs from it: the row is marked and says what it was.
 */
export function SettingsRow({
  label,
  help,
  htmlFor,
  inline,
  field,
  error,
  was,
  id,
  as: Tag = "div",
  className,
  children,
}: {
  /** An anchor of its own, for a setting that the map lists as a section. */
  id?: string;
  label: ReactNode;
  help?: ReactNode;
  /** Id of the control, when the label should be a real <label>. */
  htmlFor?: string;
  inline?: boolean;
  /** A number or short text field: see the layout below. */
  field?: boolean;
  error?: string | undefined;
  was?: string | undefined;
  as?: "div" | "li";
  className?: string;
  children?: ReactNode;
}) {
  const labelClass = "flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium";
  const name = htmlFor ? (
    <label htmlFor={htmlFor} className={labelClass}>
      {label}
    </label>
  ) : (
    <div className={labelClass}>{label}</div>
  );
  // A field: the label and the field share the first line on every screen; on a phone the help runs under both at full
  // width, on a wide screen it stays under the label. One layout for every number in Settings.
  if (field)
    return (
      <Tag
        id={id}
        className={cn("relative grid scroll-mt-24 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-3.5 sm:gap-x-6 sm:px-5", className)}
      >
        <div className="col-start-1 row-start-1 min-w-0">{name}</div>
        {help && <div className="col-span-2 row-start-2 text-sm text-muted-foreground sm:col-span-1">{help}</div>}
        <div className={cn("col-start-2 row-start-1 flex flex-col items-end gap-1 sm:flex-row-reverse sm:items-center sm:gap-3", help && "sm:row-span-2")}>
          {children}
          {was !== undefined && <span className="text-xs whitespace-nowrap text-muted-foreground">{was}</span>}
        </div>
        {error && <FieldError className="col-span-2">{error}</FieldError>}
      </Tag>
    );
  return (
    <Tag id={id} className={cn("relative flex scroll-mt-24 flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-3.5 sm:px-5", className)}>
      <div className={cn("flex min-w-0 flex-1 flex-col gap-0.5", inline ? "basis-0" : "basis-56")}>
        {name}
        {help && <div className="text-sm text-muted-foreground">{help}</div>}
      </div>
      {children && (
        <div className={cn("flex min-w-0 items-center gap-3", inline ? "shrink-0 justify-end" : "w-full justify-start sm:w-auto sm:shrink-0 sm:justify-end")}>
          {was !== undefined && <span className="order-last text-xs whitespace-nowrap text-muted-foreground sm:order-none">{was}</span>}
          {children}
        </div>
      )}
      {error && <FieldError className="basis-full">{error}</FieldError>}
    </Tag>
  );
}

/** A full-width note inside a group: quieter than a row, for context that belongs to the rows above. */
export function SettingsNote({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex min-w-0 items-start gap-2.5 px-4 py-2 text-sm wrap-anywhere text-muted-foreground sm:px-5", className)}>{children}</div>;
}

/**
 * Discard / Save for a group of settings saved together (apply model 3). While something changed it is the foot of the
 * group's card, stuck to the bottom of the screen while the group is in view, and leaving the page asks first. `scope` names
 * what is unsaved when a page has more than one group; `children` is one line about the effect of saving. After a save in
 * this visit (`savedKey`, see saved-marks.ts) the foot says when; after a reload it says nothing.
 */
export function SettingsSaveBar({
  dirty,
  pending,
  onSave,
  onDiscard,
  scope,
  savedKey,
  children,
}: {
  dirty: boolean;
  pending: boolean;
  onSave: () => void;
  onDiscard: () => void;
  scope?: string | undefined;
  savedKey?: string | undefined;
  children?: ReactNode;
}) {
  const t = useT();
  const savedAt = useSavedAt(savedKey);
  useUnsavedChanges(dirty);
  const before = useRef(dirty);
  useEffect(() => {
    // You have begun to change something. Not what was filled in when the page opened.
    if (dirty && !before.current) play("think");
    before.current = dirty;
  }, [dirty]);
  const discard = () => {
    onDiscard();
    play("shrug");
  };
  if (!dirty) {
    return savedAt === undefined ? null : (
      <p role="status" className={cn(FOOT, "justify-end gap-1.5 bg-card py-2.5 text-xs text-success in-data-card:bg-transparent")}>
        <CheckIcon className="size-3.5" aria-hidden="true" />
        {t("settings.shell.save.savedAt", { time: formatTime(savedAt) })}
      </p>
    );
  }
  return (
    <section
      className={cn(
        FOOT,
        "sticky bottom-20 z-20 flex-wrap justify-between gap-x-3 gap-y-1.5 bg-[color-mix(in_srgb,var(--primary)_9%,var(--card))] py-2.5 sm:gap-x-4 sm:py-3 md:bottom-0",
      )}
      aria-label={t("settings.form.unsaved")}
    >
      {/* On a phone the words get a line of their own, never cut, and the two buttons share the next one. */}
      <p className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium max-sm:basis-full">
        <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
        <span className="min-w-0 sm:truncate">{scope ? t("settings.save.unsavedIn", { scope }) : t("settings.form.unsaved")}</span>
      </p>
      <div className="flex shrink-0 items-center gap-2 max-sm:order-3 max-sm:grid max-sm:w-full max-sm:grid-cols-2">
        <Button variant="ghost" size="lg" className="max-sm:bg-foreground/5" disabled={pending} onClick={discard}>
          {t("settings.form.discard")}
        </Button>
        <Button size="lg" loading={pending} onClick={onSave}>
          {t("settings.form.save")}
        </Button>
      </div>
      {children && <p className="w-full text-xs text-muted-foreground max-sm:order-2 max-sm:pl-3.5 sm:-mt-1.5 sm:pl-3.5">{children}</p>}
    </section>
  );
}

/** The foot of a card; on its own (a form of several cards) it is a surface of its own. */
const FOOT = cn(
  SETTINGS_SURFACE,
  "settings-flat flex items-center px-4 sm:px-5 in-data-card:rounded-none in-data-card:ring-0 in-data-card:border-t in-data-card:border-border/50",
);

/** In the panel's own clock (24 hours, the chosen language), like every other time on screen. */
const formatTime = (at: number) => formatClock(new Date(at).toISOString());

/** After a failed validation, put focus on the first field marked invalid (once React has rendered the errors). */
export function focusFirstInvalid(root: ParentNode = document) {
  requestAnimationFrame(() => root.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
}
