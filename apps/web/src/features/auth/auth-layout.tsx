import { useId, useState, type ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";
import { BrandLoader, LogoMark } from "@/components/layout/logo";
import { LanguageToggle } from "@/components/layout/language-toggle";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * The shell of every screen before the app opens (sign-in, unlock, first password, setup): no card, the mark centred on
 * top, language and theme in the corner. Content starts at a fixed distance from the top so nothing jumps when a message
 * appears.
 */
export function QuietShell({ children, width = "sm", footer }: { children: ReactNode; width?: "sm" | "md"; footer?: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="flex items-center justify-end gap-1 p-3 md:px-6 md:py-4 [&_button]:min-h-11 [&_button]:min-w-11">
        <LanguageToggle />
        <ThemeToggle />
      </header>
      <main className="flex flex-1 flex-col items-center px-5 pt-2 pb-8 sm:pt-[clamp(1rem,15vh,9rem)]">
        <div className={cn("flex w-full flex-col gap-8", width === "sm" ? "max-w-sm" : "max-w-md")}>
          <LogoMark className="mx-auto h-12" />
          {children}
        </div>
        {footer && <div className="mt-auto pt-12">{footer}</div>}
      </main>
    </div>
  );
}

/** Centred title and at most one line under it: the one heading of a screen before the app opens. */
export function AuthHeading({ title, description }: { title: string; description?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 text-center">
      <h1 className="text-2xl leading-tight font-semibold tracking-tight text-balance">{title}</h1>
      {description && <p className="text-sm text-balance text-muted-foreground">{description}</p>}
    </div>
  );
}

/** A quiet screen with its heading: sign-in and the "cannot reach the server" gate. */
export function AuthLayout({
  title,
  description,
  width = "md",
  children,
}: {
  title: string;
  description?: ReactNode;
  width?: "sm" | "md";
  children: ReactNode;
}) {
  return (
    <QuietShell width={width}>
      <AuthHeading title={title} description={description} />
      {children}
    </QuietShell>
  );
}

/** A quiet question under the form ("Forgot password?") that opens its answer in place. */
export function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="flex flex-col items-center gap-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-11 items-center gap-1.5 rounded-md px-3 text-sm text-muted-foreground underline-offset-4 outline-none transition-colors hover:text-foreground hover:underline focus-visible:bg-accent focus-visible:text-foreground"
      >
        {label}
        <ChevronDownIcon className={cn("size-4 transition-transform", open && "rotate-180")} aria-hidden="true" />
      </button>
      <div
        id={id}
        hidden={!open}
        className="flex w-full flex-col items-center gap-3 text-center text-sm text-balance text-muted-foreground motion-safe:animate-in motion-safe:fade-in"
      >
        {children}
      </div>
    </div>
  );
}

/**
 * The account name for password managers: without one they file the master password under a random field or not at all. Off
 * screen and out of the tab order, because every owner wallet shares this password.
 */
export function VaultUsername() {
  return <input type="text" name="username" autoComplete="username" value="diversify" readOnly tabIndex={-1} aria-hidden="true" className="sr-only" />;
}

export function FullscreenLoader({ label }: { label?: string }) {
  const t = useT();
  return (
    <div className="fixed inset-0 grid place-items-center bg-background" role="status" aria-label={label ?? t("common.loading")}>
      <BrandLoader />
    </div>
  );
}
