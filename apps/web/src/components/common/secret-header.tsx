import { type ReactNode, useEffect, useState } from "react";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Mascot } from "./mascot";
import { type Figure, lengthOf } from "./mascot-play";

export const isWrongPassword = (error: unknown): boolean => error instanceof ApiError && error.code === "wrong_password";

/** The head of a window with the mascot beside its title. `small` where something else comes first; `refused`: it shakes its head once. */
export function FigureHeader({
  mood,
  small = false,
  refused = false,
  live = true,
  title,
  children,
}: {
  mood: Figure;
  small?: boolean;
  refused?: boolean;
  /** "once" where nothing goes on: it does it a single time, then stands. */
  live?: boolean | "once";
  title: ReactNode;
  /** What there is to say about it, if anything. */
  children?: ReactNode;
}) {
  return (
    <DialogHeader className={cn("flex-row gap-2 sm:items-center sm:gap-3", children ? "items-start" : "items-center")}>
      <Mascot
        mood={mood}
        live={live}
        className={cn("-my-1 -ml-1.5 size-12", !small && "sm:-my-2 sm:-ml-2 sm:size-18", refused && "motion-safe:animate-code-shake")}
      />
      <div className="flex min-w-0 flex-col gap-1">
        <DialogTitle className="leading-snug">{title}</DialogTitle>
        {children && (
          <DialogDescription asChild>
            <div>{children}</div>
          </DialogDescription>
        )}
      </div>
    </DialogHeader>
  );
}

/**
 * The head of a window that asks for the master password: the mascot covers its eyes while there is one, and shakes its head when the `error` is
 * that it is wrong. `small` for a window about a key or a phrase, whose warning comes first.
 */
export function SecretHeader({
  typed,
  error,
  small = false,
  title,
  children,
}: {
  typed: boolean;
  error?: Error | null;
  small?: boolean;
  title: string;
  children: ReactNode;
}) {
  return (
    <FigureHeader mood={typed ? "shy" : "rest"} small={small} refused={isWrongPassword(error)} title={title}>
      {children}
    </FigureHeader>
  );
}

/** The head over a secret that was just made and is shown once: glad for a moment, then the mascot covers its eyes. */
export function SecretMade({ title, children }: { title: string; children: ReactNode }) {
  const [glad, setGlad] = useState(true);
  useEffect(() => {
    const id = setTimeout(() => setGlad(false), lengthOf("glad"));
    return () => clearTimeout(id);
  }, []);
  return (
    <FigureHeader mood={glad ? "glad" : "shy"} title={title}>
      {children}
    </FigureHeader>
  );
}
