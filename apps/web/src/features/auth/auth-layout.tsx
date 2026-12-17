import type { ReactNode } from "react";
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
      <header className="flex items-center justify-end gap-1 p-3 md:px-6 md:py-4">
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
export function AuthLayout({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <QuietShell width="md">
      <AuthHeading title={title} description={description} />
      {children}
    </QuietShell>
  );
}

export function FullscreenLoader({ label }: { label?: string }) {
  const t = useT();
  return (
    <div className="fixed inset-0 grid place-items-center bg-background" role="status" aria-label={label ?? t("common.loading")}>
      <BrandLoader />
    </div>
  );
}
