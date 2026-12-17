import { useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useT } from "@/lib/i18n";

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  /** When "Cancel" could be misread (for example as "cancel my changes"): say what it does instead. */
  cancelLabel?: string;
  destructive?: boolean;
  pending?: boolean;
  /** Extra confirmation requirements (checkbox, typed phrase) disable the button until met. */
  disabled?: boolean;
  onConfirm: () => unknown;
  children?: ReactNode;
  /** For a dialog with more in it than a question (it can then scroll on a short screen). */
  className?: string;
}

/** Confirmation that stays open while the action runs, then closes on success. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  destructive,
  pending,
  disabled,
  onConfirm,
  children,
  className,
}: ConfirmDialogProps) {
  const t = useT();
  // Opened from a switch or a menu item, not from an AlertDialogTrigger: remember what had focus to give it back on close.
  const opener = useRef<HTMLElement | null>(null);
  async function confirm() {
    try {
      await onConfirm();
      onOpenChange(false);
    } catch {
      // The failed mutation already surfaced its error as a toast; keep the dialog open for a retry.
    }
  }
  return (
    <AlertDialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <AlertDialogContent
        className={className}
        onOpenAutoFocus={() => {
          opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }}
        onCloseAutoFocus={(e) => {
          if (!opener.current?.isConnected) return;
          e.preventDefault();
          opener.current.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description && <AlertDialogDescription>{description}</AlertDialogDescription>}
        </AlertDialogHeader>
        {children}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{cancelLabel ?? t("common.cancel")}</AlertDialogCancel>
          <Button variant={destructive ? "destructive" : "default"} loading={pending} disabled={disabled} onClick={() => void confirm()}>
            {confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
