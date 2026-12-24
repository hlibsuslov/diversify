import type { ReactNode } from "react";

/** One numbered step of the way in: what to do, then the thing to do it with. */
export function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3 gap-y-2">
      <span className="grid size-7 place-items-center rounded-full bg-muted text-xs font-semibold text-muted-foreground tabular-nums" aria-hidden="true">
        {n}
      </span>
      <span className="self-center text-sm font-medium">{title}</span>
      <div className="col-start-2 flex min-w-0 flex-col gap-2 max-sm:col-span-2 max-sm:col-start-1">{children}</div>
    </li>
  );
}
