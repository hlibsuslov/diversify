import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** One numbered step with its icon on a vertical rail, so a short list reads as a single path. Goes inside an <ol>. */
export function RailStep({
  n,
  icon: Icon,
  title,
  last = false,
  children,
}: {
  n: number;
  icon: LucideIcon;
  title: string;
  last?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className="grid grid-cols-[2rem_1fr] gap-x-3">
      <div className="flex flex-col items-center gap-1">
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-link">
          <Icon className="size-4" aria-hidden="true" />
        </span>
        {!last && <span className="w-px flex-1 bg-border" aria-hidden="true" />}
      </div>
      <div className={cn("flex min-w-0 flex-col gap-3", !last && "pb-6")}>
        <h2 className="flex min-h-8 items-center gap-1.5 text-sm font-medium">
          <span className="text-muted-foreground tabular-nums">{n}.</span>
          {title}
        </h2>
        {children}
      </div>
    </li>
  );
}
