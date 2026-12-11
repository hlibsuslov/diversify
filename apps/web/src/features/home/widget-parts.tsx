import type { ComponentType, ReactNode, SVGProps } from "react";
import { Link } from "react-router";
import { ArrowRightIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SectionHead, Surface } from "@/components/common/section";
import { formatPct } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Frame every block shares: the title above, one quiet action on the right. The section is a size container, so
 * a block answers to the width it was given (left column, right column or full width), not to the screen.
 */
export function Widget({
  id,
  title,
  description,
  action,
  children,
}: {
  id: string;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="@container flex min-w-0 flex-col gap-4">
      <SectionHead id={id} title={title} description={description} action={action} />
      {children}
    </section>
  );
}

/** The ghost link in a block's title row. */
export function WidgetLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Button asChild variant="ghost" size="lg">
      <Link to={to}>
        {children} <ArrowRightIcon data-icon="inline-end" />
      </Link>
    </Button>
  );
}

export function WidgetEmpty({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <Surface className="flex flex-col items-center gap-3 px-6 py-10 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Icon className="size-5" aria-hidden="true" />
      </span>
      <p className="text-lg font-semibold">{title}</p>
      {description && <p className="text-muted-foreground">{description}</p>}
      {action}
    </Surface>
  );
}

export function WidgetLoading({ label, rows = 3, className }: { label: string; rows?: number; className?: string }) {
  return (
    <div className="flex flex-col gap-3" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className={cn("h-16 rounded-3xl", className)} />
      ))}
    </div>
  );
}

/** A 24-hour move: the sign is written out, so colour is never the only cue. */
export function PriceChange({ pct, className }: { pct: number | null | undefined; className?: string }) {
  const tone = !pct ? "text-muted-foreground" : pct > 0 ? "text-success" : "text-danger";
  return <span className={cn("text-sm font-medium tabular-nums", tone, className)}>{formatPct(pct, { sign: true })}</span>;
}
