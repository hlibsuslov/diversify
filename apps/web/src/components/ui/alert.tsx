import { Children, isValidElement, type ComponentProps, type ReactNode } from "react";
import { CircleCheckIcon, InfoIcon, ShieldAlertIcon, TriangleAlertIcon } from "lucide-react";
import { cn } from "@/lib/utils";

const TONE = {
  default: { icon: InfoIcon, color: "text-info" },
  info: { icon: InfoIcon, color: "text-info" },
  warning: { icon: TriangleAlertIcon, color: "text-warning" },
  danger: { icon: ShieldAlertIcon, color: "text-danger" },
  destructive: { icon: ShieldAlertIcon, color: "text-destructive" },
  success: { icon: CircleCheckIcon, color: "text-success" },
} as const;

type Tone = keyof typeof TONE;

/** Shared row for feedback with optional detail and trailing actions. */
function InlineAlert({
  variant = "default",
  icon,
  figure,
  actions,
  contentRole,
  className,
  children,
  ...props
}: ComponentProps<"div"> & {
  variant?: Tone;
  icon?: ReactNode;
  /** A picture instead of the icon, at its own size. */
  figure?: ReactNode;
  actions?: ReactNode;
  contentRole?: ComponentProps<"div">["role"];
}) {
  const { icon: Icon, color } = TONE[variant];
  return (
    <div
      data-inline-alert=""
      className={cn(
        "flex min-h-10 w-full min-w-0 flex-wrap items-center gap-x-4 gap-y-1 px-1 py-2 text-left text-sm [[data-inline-alert]+&]:border-t [[data-inline-alert]+&]:border-border/70",
        className,
      )}
      {...props}
    >
      <div className={cn("flex min-w-0 flex-1 basis-60 gap-3", figure ? "items-center" : "items-start")}>
        {figure ?? (
          <span aria-hidden="true" className={cn("mt-0.5 grid size-[17px] shrink-0 place-items-center [&>svg]:size-full", color)}>
            {icon ?? <Icon />}
          </span>
        )}
        <div role={contentRole} className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5 leading-snug wrap-anywhere">
          {children}
        </div>
      </div>
      {actions && (
        <div className="ms-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-1 [&_[data-slot=button]]:max-w-full [&_[data-slot=button]]:whitespace-normal">
          {actions}
        </div>
      )}
    </div>
  );
}

function Alert({ children, icon, ...props }: ComponentProps<"div"> & { variant?: Tone; icon?: ReactNode; figure?: ReactNode }) {
  const parts = Children.toArray(children);
  const actions = parts.filter((part) => isValidElement(part) && part.type === AlertAction);
  const content = parts.filter((part) => !(isValidElement(part) && part.type === AlertAction));
  return (
    <InlineAlert data-slot="alert" role="alert" icon={icon} actions={actions.length ? actions : undefined} {...props}>
      {content}
    </InlineAlert>
  );
}

function AlertTitle({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="alert-title" className={cn("min-w-0 font-medium text-foreground [&_a]:underline [&_a]:underline-offset-3", className)} {...props} />;
}

function AlertDescription({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        "min-w-0 text-muted-foreground [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground [&_p:not(:last-child)]:mb-2",
        className,
      )}
      {...props}
    />
  );
}

function AlertAction({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="alert-action" className={cn("flex min-w-0 flex-wrap items-center gap-2", className)} {...props} />;
}

export { Alert, AlertTitle, AlertDescription, AlertAction, InlineAlert };
