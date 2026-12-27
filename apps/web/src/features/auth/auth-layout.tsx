import { useId, useState, type ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";
import { MascotPicture, type PictureMood } from "@/components/common/mascot-picture";
import { BrandLoader } from "@/components/layout/logo";
import { LanguageToggle } from "@/components/layout/language-toggle";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { CoverState } from "./cover-walk";
import { MascotCover } from "./mascot-cover";

/** From the header to the mascot. The start-up picture stands at the same place (index.html, #boot). */
const TOP = "pt-2 sm:pt-[clamp(1rem,15vh,9rem)]";
/** The steps of setup are longer. On a low window all is closer together, or their button would be below its edge. */
const SETUP_TOP = "pt-2 sm:pt-[clamp(1rem,5vh,4rem)] [@media(max-height:800px)]:pt-0";

/**
 * The shell of every screen before the app opens (sign-in, unlock, first password, setup): no card, the mascot centred on
 * top, language and theme in the corner. Content starts at a fixed distance from the top so nothing jumps when a message
 * appears.
 */
export function QuietShell({
  children,
  width = "sm",
  setup = false,
  mood = "rest",
  refused,
  cover,
  footer,
}: {
  children: ReactNode;
  width?: "sm" | "md";
  /** A step of setup: closer to the top, and a smaller mascot on a low window. */
  setup?: boolean;
  mood?: PictureMood;
  /** What was just given is refused: it shakes its head once. */
  refused?: boolean;
  /** Over a password or a recovery phrase, in place of `mood`. */
  cover?: CoverState;
  footer?: ReactNode;
}) {
  const figure = cn("mx-auto -mb-2 h-32", setup && "[@media(max-height:800px)]:h-[96px]");
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="flex items-center justify-end gap-1 p-3 md:px-6 md:py-4 [&_button]:min-h-11 [&_button]:min-w-11">
        <LanguageToggle />
        <ThemeToggle />
      </header>
      <main className={cn("flex flex-1 flex-col items-center px-5 pb-8", setup ? SETUP_TOP : TOP)}>
        <div className={cn("flex w-full flex-col gap-8", setup && "[@media(max-height:800px)]:gap-5", width === "sm" ? "max-w-sm" : "max-w-md")}>
          {cover ? <MascotCover {...cover} className={figure} /> : <MascotPicture mood={mood} refused={refused} className={figure} />}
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
  mood,
  refused,
  children,
}: {
  title: string;
  description?: ReactNode;
  width?: "sm" | "md";
  mood?: PictureMood;
  refused?: boolean;
  children: ReactNode;
}) {
  return (
    <QuietShell width={width} mood={mood} refused={refused}>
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
    <div className="fixed inset-0 bg-background" role="status" aria-label={label ?? t("common.loading")}>
      {/* As high as the header of QuietShell. */}
      <div className="h-17 md:h-19" />
      <div className={TOP}>
        <BrandLoader />
      </div>
    </div>
  );
}
