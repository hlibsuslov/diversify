/**
 * The Settings shell: every settings page is built from these parts. Conventions for all of Settings:
 *
 * Layout
 * - `SettingsPage` = `PAGE.split`, centered: section nav (left on lg, a scrolling tab bar on phones) + one reading column: h1 and one line of
 *   description, then sections. Nothing else goes in the header.
 * - `SettingsSection` = heading (small icon, title, optional status badge, one quiet line) stacked ABOVE its card, with an
 *   optional `action` on the heading's right. No side column of explanations: a single setting does not repeat its
 *   section's description, and secondary detail goes in a `SettingsNote` or a hint, not in the row help.
 * - `SettingsGroup` = the rows of one section in one surface; `SettingsRow` = label + one-line help on the left, the
 *   control (or the action that changes this setting) on the right. An action sits in the row of the setting it changes.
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
import { useId, type ComponentType, type ReactNode, type SVGProps } from "react";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { PAGE } from "@/components/layout/frame";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { UnsavedChangesProvider, useUnsavedChanges } from "./leave-guard";
import { SettingsNav } from "./settings-nav";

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

/** The settings layout: the section list and one reading column with the page title, then its sections. */
export function SettingsPage({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <UnsavedChangesProvider>
      {/* Nav 13rem + 3rem + content 52rem, centered as one block; below lg the chip bar and the content share the 52rem column. */}
      <div
        className={cn(PAGE.split, "grid max-w-[52rem] grid-cols-[minmax(0,1fr)] gap-5 md:gap-5 lg:max-w-[68rem] lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-12")}
      >
        <SettingsNav />
        <div className="flex w-full min-w-0 flex-col gap-8 md:gap-10">
          <header className="flex min-w-0 flex-col gap-1">
            <h1 className="text-2xl leading-tight font-semibold tracking-tight text-balance md:text-[1.75rem]">{title}</h1>
            {description && <p className="text-sm text-muted-foreground md:text-base">{description}</p>}
          </header>
          {children}
        </div>
      </div>
    </UnsavedChangesProvider>
  );
}

/**
 * One group of settings: a heading (icon, title, status, one quiet line), an optional action on its right, then its card.
 * `danger` outlines the card in red (real money is at stake).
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
    <section id={id} aria-labelledby={headingId} data-tone={tone} className="group/section flex scroll-mt-32 flex-col gap-3">
      <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 px-0.5">
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
          <h2 id={headingId} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base leading-snug font-semibold tracking-tight">
            {icon && <SectionIcon icon={icon} tone={tone} />}
            {title}
            {badge}
          </h2>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
      </header>
      <div className="flex min-w-0 flex-col gap-3">{children}</div>
    </section>
  );
}

/** The section's icon inline with its title: a quiet marker, not a tile. */
function SectionIcon({ icon: Icon, tone }: { icon: IconSource; tone?: "danger" | undefined }) {
  if (typeof Icon === "string") return <img src={Icon} alt="" aria-hidden="true" draggable={false} className="size-5 shrink-0 rounded" />;
  return <Icon aria-hidden="true" className={cn("size-[1.125rem] shrink-0", tone === "danger" ? "text-destructive" : "text-muted-foreground")} />;
}

export const SURFACE =
  "overflow-hidden rounded-2xl bg-card shadow-xs ring-1 ring-foreground/10 group-data-[tone=danger]/section:ring-2 group-data-[tone=danger]/section:ring-destructive/60";

/** Rows of one section in a single rounded surface, divided by hairlines. */
export function SettingsGroup({ children, className, list }: { children: ReactNode; className?: string; list?: boolean }) {
  const Tag = list ? "ul" : "div";
  return <Tag className={cn(SURFACE, "divide-y divide-border/70", className)}>{children}</Tag>;
}

/** The same surface with free-form padded content (a form, a code block). */
export function SettingsPanel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn(SURFACE, "flex flex-col gap-4 p-4 sm:p-5", className)}>{children}</div>;
}

/**
 * One setting: label and a one-line help on the left, the control on the right.
 * On a narrow screen the control drops under the text and fills the width, unless `inline` keeps it beside it (switches, compact inputs).
 */
export function SettingsRow({
  label,
  help,
  htmlFor,
  inline,
  error,
  as: Tag = "div",
  className,
  children,
}: {
  label: ReactNode;
  help?: ReactNode;
  /** Id of the control, when the label should be a real <label>. */
  htmlFor?: string;
  inline?: boolean;
  error?: string | undefined;
  as?: "div" | "li";
  className?: string;
  children?: ReactNode;
}) {
  return (
    <Tag className={cn("flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-4 sm:px-5", className)}>
      <div className={cn("flex min-w-0 flex-1 flex-col gap-0.5", inline ? "basis-0" : "basis-56")}>
        {htmlFor ? (
          <label htmlFor={htmlFor} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">
            {label}
          </label>
        ) : (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">{label}</div>
        )}
        {help && <div className="text-sm text-muted-foreground">{help}</div>}
      </div>
      {children && (
        <div className={cn("flex min-w-0 items-center gap-2", inline ? "shrink-0 justify-end" : "w-full justify-start sm:w-auto sm:shrink-0 sm:justify-end")}>
          {children}
        </div>
      )}
      {error && <FieldError className="basis-full">{error}</FieldError>}
    </Tag>
  );
}

/** A full-width note inside a group: quieter than a row, for context that belongs to the rows above. */
export function SettingsNote({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex items-start gap-2.5 bg-muted/40 px-4 py-3 text-sm text-muted-foreground sm:px-5", className)}>{children}</div>;
}

/**
 * Discard / Save for a group of settings saved together (apply model 3). Shows only while something changed, sticks to the
 * bottom of the screen while its group is in view, and makes leaving the page ask first. `scope` names what is unsaved when
 * a page has more than one group; `children` is one line about the effect of saving (who it applies to).
 */
export function SettingsSaveBar({
  dirty,
  pending,
  onSave,
  onDiscard,
  scope,
  children,
}: {
  dirty: boolean;
  pending: boolean;
  onSave: () => void;
  onDiscard: () => void;
  scope?: string | undefined;
  children?: ReactNode;
}) {
  const t = useT();
  useUnsavedChanges(dirty);
  if (!dirty) return null;
  return (
    <section
      className="sticky bottom-20 z-20 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-2xl border bg-card p-3 pl-4 shadow-lg md:bottom-4"
      aria-label={t("settings.form.unsaved")}
    >
      <div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
        <span className="text-sm font-medium">{scope ? t("settings.save.unsavedIn", { scope }) : t("settings.form.unsaved")}</span>
        {children && <span className="text-sm text-muted-foreground">{children}</span>}
      </div>
      <span className="flex gap-2">
        <Button variant="outline" size="lg" disabled={pending} onClick={onDiscard}>
          {t("settings.form.discard")}
        </Button>
        <Button size="lg" loading={pending} onClick={onSave}>
          {t("settings.form.save")}
        </Button>
      </span>
    </section>
  );
}

/** After a failed validation, put focus on the first field marked invalid (once React has rendered the errors). */
export function focusFirstInvalid(root: ParentNode = document) {
  requestAnimationFrame(() => root.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
}
