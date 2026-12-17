import type { ComponentProps, ReactNode } from "react";
import { InfoIcon, ShieldAlertIcon, TriangleAlertIcon, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

type NoticeTone = "info" | "warning" | "danger";

const TONE: Record<NoticeTone, { icon: LucideIcon; iconClass: string; frame: string }> = {
  info: { icon: InfoIcon, iconClass: "text-info", frame: "border-border" },
  warning: { icon: TriangleAlertIcon, iconClass: "text-warning", frame: "border-warning/40" },
  danger: { icon: ShieldAlertIcon, iconClass: "text-danger", frame: "border-danger/50" },
};

/**
 * The one notice row of the app: a small status icon, one line of text with at most one muted second line, and actions
 * on the right at the standard control size (`Button` default, 36 px). Same height and padding everywhere; on a narrow
 * screen the actions drop under the text and stay right-aligned. Use it for a question or a pending decision
 * ("Set as primary?", Approve / Reject); plain warnings in a form stay `Alert`.
 */
export function Notice({
  tone = "info",
  icon,
  title,
  detail,
  actions,
  className,
  ...props
}: Omit<ComponentProps<"div">, "title"> & {
  tone?: NoticeTone;
  icon?: LucideIcon;
  title: ReactNode;
  detail?: ReactNode;
  actions?: ReactNode;
}) {
  const style = TONE[tone];
  const Icon = icon ?? style.icon;
  return (
    <div
      data-slot="notice"
      data-tone={tone}
      className={cn("flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border bg-card py-1.5 pr-1.5 pl-3 text-sm", style.frame, className)}
      {...props}
    >
      <div className="flex min-w-0 flex-1 basis-48 gap-3 py-1 leading-snug">
        <Icon className={cn("mt-0.5 size-4 shrink-0", style.iconClass)} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="font-medium text-foreground">{title}</p>
          {detail && <p className="mt-0.5 break-words text-muted-foreground">{detail}</p>}
        </div>
      </div>
      {actions && <div className="ms-auto flex shrink-0 flex-wrap items-center justify-end gap-1.5">{actions}</div>}
    </div>
  );
}
