import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { SURFACE } from "./settings-section";

export type StatusTone = "success" | "warning" | "danger" | "neutral" | "info";

/** A status word with a dot, so the state reads without relying on colour. */
export function StatusBadge({ tone, children }: { tone: StatusTone; children: ReactNode }) {
  return (
    <Badge variant={tone}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {children}
    </Badge>
  );
}

/** A brand mark on a quiet tile; `corner` is an optional second mark pinned to its corner. */
export function BrandTile({ src, corner }: { src: string; corner?: string }) {
  return (
    <span className="relative grid size-12 shrink-0 place-items-center rounded-xl bg-card ring-1 ring-foreground/10">
      <img src={src} alt="" draggable={false} className="size-8 rounded-md" />
      {corner && (
        <span className="absolute -right-1.5 -bottom-1.5 grid size-5 place-items-center rounded-full bg-card ring-1 ring-foreground/15">
          <img src={corner} alt="" draggable={false} className="size-3.5" />
        </span>
      )}
    </span>
  );
}

/**
 * One service on the Integrations page, the same shape for each: who it is, where it stands in words (not set up, needs
 * binding, connected, last check failed), a few facts it can prove, and the next step as the one filled button.
 */
export function IntegrationCard({
  id,
  tile,
  name,
  tagline,
  status,
  facts,
  actions,
  note,
}: {
  id?: string;
  tile: ReactNode;
  name: string;
  tagline: string;
  status: ReactNode;
  facts?: { label: string; value: ReactNode }[];
  actions: ReactNode;
  /** Something the owner should read before acting, such as the last error. */
  note?: ReactNode;
}) {
  return (
    <article id={id} className={cn(SURFACE, "flex scroll-mt-32 flex-col gap-5 p-5")}>
      <header className="flex items-start gap-3.5">
        {tile}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h2 className="text-base leading-snug font-semibold tracking-tight">{name}</h2>
            {status}
          </div>
          <p className="text-sm text-muted-foreground">{tagline}</p>
        </div>
      </header>
      {note}
      {facts && facts.length > 0 && (
        <dl className="flex flex-col text-sm">
          {facts.map((f) => (
            <div key={f.label} className="flex min-h-10 items-center justify-between gap-4 border-t border-border/70 py-2">
              <dt className="shrink-0 text-muted-foreground">{f.label}</dt>
              <dd className="flex min-w-0 flex-wrap items-center justify-end gap-1.5 text-right font-medium [overflow-wrap:anywhere]">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <footer className="mt-auto flex flex-col gap-2 pt-1 min-[400px]:flex-row min-[400px]:flex-wrap min-[400px]:items-center [&>*]:max-w-full">
        {actions}
      </footer>
    </article>
  );
}
