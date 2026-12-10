import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { BrandLoader, LogoMark } from "@/components/layout/logo";
import { LanguageToggle } from "@/components/layout/language-toggle";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Logo and theme toggle on top, one centered column below. Used by every screen before the app opens. */
export function AuthShell({ children, align = "center" }: { children: ReactNode; align?: "center" | "top" }) {
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="flex items-center justify-between p-4 md:px-6">
        <span className="flex items-center gap-2">
          <LogoMark className="h-8" />
        </span>
        <div className="flex items-center gap-2">
          <LanguageToggle />
          <ThemeToggle />
        </div>
      </header>
      <main className={cn("flex flex-1 justify-center px-4 pt-6 pb-12", align === "center" ? "items-start sm:items-center sm:pt-0" : "items-start sm:pt-12")}>
        <div className="flex w-full max-w-md flex-col gap-6">{children}</div>
      </main>
    </div>
  );
}

/**
 * The quiet shell for the vault screens (unlock, first password, setup): no card, the hlixli mark centred on top, the
 * toggles tucked into the corner. Content starts at a fixed distance from the top so nothing jumps when a message appears.
 */
export function QuietShell({ children, width = "sm", footer }: { children: ReactNode; width?: "sm" | "md"; footer?: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="flex items-center justify-end gap-2 p-4 md:px-6">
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

/** Centered single-column layout for the sign-in and vault gates. The icon says at a glance what the screen is for. */
export function AuthLayout({ title, description, icon: Icon, children }: { title: string; description?: ReactNode; icon?: LucideIcon; children: ReactNode }) {
  return (
    <AuthShell>
      <div className="flex flex-col gap-4">
        {Icon && (
          <span className="grid size-11 place-items-center rounded-xl bg-primary/10 text-link">
            <Icon className="size-5" aria-hidden="true" />
          </span>
        )}
        <div className="flex flex-col gap-1.5">
          <h1 className="text-2xl leading-tight font-semibold tracking-tight text-balance">{title}</h1>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
      </div>
      {children}
    </AuthShell>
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
