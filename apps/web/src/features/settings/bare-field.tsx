import type { ReactNode } from "react";

/** A borderless Telegram field. Its dark fill stays the same while typing. */
export const BARE =
  "block w-full min-w-0 rounded-xl bg-muted/60 px-3 py-2 text-base outline-none transition-colors placeholder:text-muted-foreground focus:bg-muted aria-invalid:bg-destructive/10 dark:bg-field dark:focus:bg-field dark:aria-invalid:bg-destructive/15 md:text-sm";

/** The field's name and what goes at its other end above it, one line about it or what is wrong below. */
export function BareField({
  id,
  label,
  aside,
  note,
  error,
  children,
}: {
  id: string;
  label: string;
  aside?: ReactNode;
  note?: ReactNode;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-center justify-between gap-2 px-3 text-xs text-muted-foreground">
        <label htmlFor={id}>{label}</label>
        {aside}
      </div>
      {children}
      {(error || note) && (
        <p role={error ? "alert" : undefined} className={`mt-1 px-3 text-xs ${error ? "text-destructive" : "text-muted-foreground"}`}>
          {error || note}
        </p>
      )}
    </div>
  );
}
