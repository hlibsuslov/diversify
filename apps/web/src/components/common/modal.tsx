import { useRef, type ReactNode, type RefObject } from "react";
import { Tabs } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Large windows take the whole screen on a phone, like a sheet (the strategy window does the same). */
const SHEET_ON_PHONE =
  "max-sm:inset-0 max-sm:h-dvh max-sm:max-h-none max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:ring-0";

const SIZE = {
  sm: "sm:max-w-md",
  md: "sm:max-w-xl",
  lg: `sm:max-w-3xl ${SHEET_ON_PHONE}`,
  xl: `sm:max-w-5xl ${SHEET_ON_PHONE}`,
} as const;

interface ModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  headerAside?: ReactNode;
  /** The mascot on the left of the title. */
  figure?: ReactNode;
  size?: keyof typeof SIZE;
  /** A fixed strip between the header and the scrolling body, such as tabs. */
  toolbar?: ReactNode;
  /** Fixed actions at the bottom. */
  footer?: ReactNode;
  /** Makes the toolbar and body share one tab context (TabsList in the toolbar, TabsContent in the body). */
  tabs?: { value: string; onValueChange: (value: string) => void };
  children: ReactNode;
  contentClassName?: string;
  headerClassName?: string;
  bodyClassName?: string;
  footerClassName?: string;
  /** Where the focus goes back when what opened the dialog is gone (a popover's button). */
  returnFocus?: RefObject<HTMLElement | null>;
}

/**
 * Centered dialog for every form and detail view: fixed header and footer, scrolling body.
 * Details and editors never slide in from the side.
 */
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  headerAside,
  figure,
  size = "lg",
  toolbar,
  footer,
  tabs,
  children,
  contentClassName,
  headerClassName,
  bodyClassName,
  footerClassName,
  returnFocus,
}: ModalProps) {
  const t = useT();
  // A dialog opened from a button, not from a DialogTrigger, has no trigger to give focus back to: remember what had it.
  const opener = useRef<HTMLElement | null>(null);
  const inner = (
    <>
      {toolbar && <div className="shrink-0 border-b px-4 py-2">{toolbar}</div>}
      <div className={cn("min-h-0 flex-1 overflow-y-auto p-4", bodyClassName)}>{children}</div>
      {footer && <DialogFooter className={cn("mx-0 mb-0 flex-wrap items-center rounded-b-xl max-sm:rounded-none", footerClassName)}>{footer}</DialogFooter>}
    </>
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn("flex max-h-[90dvh] flex-col gap-0 p-0", SIZE[size], contentClassName)}
        // Keep focus on the dialog itself: auto-focusing the first field would select its text.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          e.currentTarget instanceof HTMLElement && e.currentTarget.focus();
        }}
        onCloseAutoFocus={(e) => {
          const target = opener.current?.isConnected ? opener.current : returnFocus?.current;
          if (!target?.isConnected) return;
          e.preventDefault();
          target.focus();
        }}
      >
        <DialogHeader className={cn("gap-1 border-b p-4 pr-14", figure && "relative pl-20", headerClassName)}>
          {figure && <div className="absolute top-1/2 left-3 -translate-y-1/2">{figure}</div>}
          {headerAside ? (
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-1">
              <DialogTitle className="text-base">{title}</DialogTitle>
              {headerAside}
            </div>
          ) : (
            <DialogTitle className="text-base">{title}</DialogTitle>
          )}
          {description ? <DialogDescription>{description}</DialogDescription> : <DialogDescription className="sr-only">{t("common.dialog")}</DialogDescription>}
        </DialogHeader>
        {tabs ? (
          <Tabs value={tabs.value} onValueChange={tabs.onValueChange} className="contents">
            {inner}
          </Tabs>
        ) : (
          inner
        )}
      </DialogContent>
    </Dialog>
  );
}
