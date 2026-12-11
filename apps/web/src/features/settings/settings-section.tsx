import { useId, type ComponentType, type ReactNode, type SVGProps } from "react";
import { useLocation } from "react-router";
import { FieldError } from "@/components/ui/field";
import { cn } from "@/lib/utils";
import { SettingsNav, SETTINGS_PAGES } from "./settings-nav";

type IconSource = ComponentType<SVGProps<SVGSVGElement>> | string;

/** A square tile for a line icon, or for a brand image saved under public/services (a string path). */
export function SettingsIcon({
  icon: Icon,
  size = "md",
  tone,
  className,
}: {
  icon: IconSource;
  size?: "md" | "lg";
  tone?: "danger" | undefined;
  className?: string;
}) {
  const lg = size === "lg";
  const brand = typeof Icon === "string";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 place-items-center",
        lg ? "size-12 rounded-2xl" : "size-9 rounded-lg",
        brand ? "bg-card ring-1 ring-foreground/10" : tone === "danger" ? "bg-destructive/10 text-destructive" : "bg-primary/10 text-link",
        className,
      )}
    >
      {brand ? <img src={Icon} alt="" draggable={false} className={lg ? "size-7" : "size-5"} /> : <Icon className={lg ? "size-6" : "size-[1.125rem]"} />}
    </span>
  );
}

/**
 * The settings layout: a section list on the left (a scrollable tab bar on phones) and the page on the right.
 * The page is a title, then sections; on a wide screen each section is a heading column beside its card.
 */
export function SettingsPage({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  const { pathname } = useLocation();
  const page = SETTINGS_PAGES.find((p) => (p.end ? pathname === p.to : pathname.startsWith(p.to)));
  return (
    <div className="grid w-full grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-[14rem_minmax(0,1fr)] lg:gap-12">
      <SettingsNav />
      <div className="flex min-w-0 flex-col gap-8 xl:gap-10">
        <header className="flex items-center gap-4">
          {page && <SettingsIcon icon={page.icon} size="lg" className="hidden sm:grid" />}
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="text-2xl leading-tight font-semibold tracking-tight text-balance md:text-[1.75rem]">{title}</h1>
            {description && <p className="max-w-2xl text-sm text-muted-foreground md:text-base">{description}</p>}
          </div>
        </header>
        {children}
      </div>
    </div>
  );
}

/**
 * One group of settings: a heading (icon, title, one quiet line) and then its card.
 * From xl up the heading sits in its own column beside the card; below that it stacks above it.
 * `danger` outlines the card in red (real money is at stake).
 */
export function SettingsSection({
  title,
  description,
  badge,
  icon,
  tone,
  id,
  children,
}: {
  title: ReactNode;
  description?: ReactNode | undefined;
  /** Small status next to the title. */
  badge?: ReactNode | undefined;
  icon?: IconSource | undefined;
  tone?: "danger" | undefined;
  id?: string | undefined;
  children?: ReactNode | undefined;
}) {
  const headingId = useId();
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      data-tone={tone}
      className="group/section grid scroll-mt-32 gap-3 xl:grid-cols-[15rem_minmax(0,1fr)] xl:items-start xl:gap-10 xl:border-t xl:border-border/70 xl:pt-10"
    >
      <header className="flex items-start gap-3 px-0.5 xl:flex-col xl:gap-4">
        {icon && <SettingsIcon icon={icon} tone={tone} className="mt-px xl:mt-0" />}
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id={headingId} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base leading-snug font-semibold tracking-tight">
            {title}
            {badge}
          </h2>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
      </header>
      <div className="flex min-w-0 flex-col gap-3">{children}</div>
    </section>
  );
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
        {help && <p className="text-sm text-muted-foreground">{help}</p>}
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
