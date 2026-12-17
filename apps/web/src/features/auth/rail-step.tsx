import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** One numbered step on a vertical rail, so a short list reads as a single path. Goes inside an <ol>. */
export function RailStep({ n, title, last = false, children }: { n: number; title: string; last?: boolean; children?: ReactNode }) {
  return (
    <li className="grid grid-cols-[2rem_1fr] gap-x-3">
      <div className="flex flex-col items-center gap-1">
        <span className="grid size-8 shrink-0 place-items-center rounded-full border text-sm font-medium text-muted-foreground tabular-nums" aria-hidden="true">
          {n}
        </span>
        {!last && <span className="w-px flex-1 bg-border" aria-hidden="true" />}
      </div>
      <div className={cn("flex min-w-0 flex-col gap-3", !last && "pb-6")}>
        <h2 className="flex min-h-8 items-center text-sm font-medium">{title}</h2>
        {children}
      </div>
    </li>
  );
}
