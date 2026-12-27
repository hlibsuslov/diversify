import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import { CircleCheckIcon, OctagonIcon, TriangleAlertIcon, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Mascot } from "./mascot";
import type { Figure } from "./mascot-play";

const LOOK = {
  default: { icon: CircleCheckIcon, color: "text-primary", button: "" },
  warning: { icon: TriangleAlertIcon, color: "text-warning", button: "bg-warning text-popover hover:bg-warning/85 focus-visible:bg-warning/85" },
  destructive: {
    icon: OctagonIcon,
    color: "text-destructive",
    button: "bg-destructive text-destructive-foreground hover:bg-destructive/85 focus-visible:bg-destructive/85",
  },
} as const;

type ConfirmVariant = keyof typeof LOOK;

export function ConfirmAction({ tone = "default", className, ...props }: Omit<ComponentProps<typeof Button>, "variant"> & { tone?: ConfirmVariant }) {
  return <Button variant="default" className={cn("h-auto min-h-9 max-w-full whitespace-normal", LOOK[tone].button, className)} {...props} />;
}

export function ConfirmActions({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="confirm-actions" className={cn("flex min-w-0 flex-wrap items-center justify-end gap-2", className)} {...props} />;
}

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  /** When "Cancel" could be misread (for example as "cancel my changes"): say what it does instead. */
  cancelLabel?: string;
  variant?: ConfirmVariant;
  icon?: LucideIcon;
  /** The mascot beside the title, moving while it asks. Never for a question about money or what may be spent (docs/design/mascot.md). */
  figure?: Figure | undefined;
  pending?: boolean;
  /** Extra confirmation requirements (checkbox, typed phrase) disable the button until met. */
  disabled?: boolean;
  onConfirm: () => unknown;
  children?: ReactNode;
  /** An alternate action between cancel and the main action, for a three-way choice. */
  secondaryAction?: { label: string; onClick: () => void };
}

/** Confirmation that stays open while the action runs, then closes on success. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  variant = "default",
  icon: Icon = LOOK[variant].icon,
  figure,
  pending,
  disabled,
  onConfirm,
  children,
  secondaryAction,
}: ConfirmDialogProps) {
  const t = useT();
  const inFlight = useRef(false);
  const [running, setRunning] = useState(false);
  const busy = pending || running;
  // Opened from a switch or a menu item, not from an AlertDialogTrigger: remember what had focus to give it back on close.
  const opener = useRef<HTMLElement | null>(null);
  async function confirm() {
    if (pending || disabled || inFlight.current) return;
    inFlight.current = true;
    setRunning(true);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch {
      // The failed mutation already surfaced its error as a toast; keep the dialog open for a retry.
    } finally {
      inFlight.current = false;
      setRunning(false);
    }
  }
  return (
    <AlertDialog open={open} onOpenChange={(next) => !pending && !inFlight.current && onOpenChange(next)}>
      <AlertDialogContent
        data-confirm-variant={variant}
        aria-busy={busy || undefined}
        onOpenAutoFocus={(event) => {
          opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          const content = event.currentTarget;
          if (content instanceof HTMLElement && content.scrollHeight > content.clientHeight) {
            event.preventDefault();
            content.scrollTop = 0;
            content.focus({ preventScroll: true });
          }
        }}
        onCloseAutoFocus={(e) => {
          if (!opener.current?.isConnected) return;
          e.preventDefault();
          opener.current.focus();
        }}
      >
        <AlertDialogHeader className={figure && "flex items-center gap-2"}>
          {figure && <Mascot mood={figure} live className="-my-2.5 -ml-2 size-14" />}
          <AlertDialogTitle>
            <Icon aria-hidden="true" className={cn("mt-0.5 size-[20px] shrink-0", LOOK[variant].color)} />
            <span className="min-w-0 wrap-anywhere">{title}</span>
          </AlertDialogTitle>
        </AlertDialogHeader>
        <div className="flex shrink-0 flex-col gap-3">
          <AlertDialogDescription asChild>
            <div className={description ? undefined : "sr-only"}>{description || title}</div>
          </AlertDialogDescription>
          {children}
        </div>
        <ConfirmActions className="shrink-0">
          <AlertDialogCancel variant="ghost" className="h-auto min-h-9 max-w-full whitespace-normal" disabled={busy}>
            {cancelLabel ?? t("common.cancel")}
          </AlertDialogCancel>
          {secondaryAction && (
            <Button
              type="button"
              variant="ghost"
              className="h-auto min-h-9 max-w-full whitespace-normal"
              disabled={busy}
              onClick={() => {
                if (!pending && !inFlight.current) secondaryAction.onClick();
              }}
            >
              {secondaryAction.label}
            </Button>
          )}
          <ConfirmAction tone={variant} loading={busy} disabled={disabled} onClick={() => void confirm()}>
            {confirmLabel}
          </ConfirmAction>
        </ConfirmActions>
      </AlertDialogContent>
    </AlertDialog>
  );
}
