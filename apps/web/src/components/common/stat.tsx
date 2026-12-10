import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface StatProps {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: "default" | "danger" | "warning" | "success";
}

const TONE = { default: "text-foreground", danger: "text-danger", warning: "text-warning", success: "text-success" } as const;

/** Numbers first: small muted label, large tabular value. */
export function Stat({ label, value, hint, tone = "default" }: StatProps) {
  return (
    <div className="flex min-w-0 flex-col gap-1 bg-card p-4">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("truncate text-2xl leading-none font-semibold tabular-nums", TONE[tone])}>{value}</dd>
      {hint && <dd className="truncate text-xs text-muted-foreground">{hint}</dd>}
    </div>
  );
}

/** Hairline-divided grid of stats inside one bordered surface. */
export function StatGrid({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <dl className={cn("grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border", className)}>{children}</dl>
  );
}
