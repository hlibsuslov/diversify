import { useTheme } from "@/lib/theme";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react";

// Under the text beside the icon: its 48 px and the gap after it.
const UNDER_TEXT = "max-sm:order-last! max-sm:ml-[calc(48px+--spacing(2.5))]! max-sm:h-8! max-sm:px-3!";

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme } = useTheme();

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group font-sans!"
      gap={8}
      icons={{
        success: <CircleCheckIcon className="size-[17px] text-success" />,
        info: <InfoIcon className="size-[17px] text-info" />,
        warning: <TriangleAlertIcon className="size-[17px] text-warning" />,
        error: <OctagonXIcon className="size-[17px] text-danger" />,
        loading: <Loader2Icon className="size-[17px] animate-spin text-info" />,
      }}
      style={
        {
          // Wide enough for a title and a line of facts beside its buttons (phones take the screen's width anyway).
          "--width": "540px",
          "--normal-bg": "var(--popover)",
          "--normal-bg-hover": "var(--muted)",
          "--normal-text": "var(--popover-foreground)",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast:
            "gap-x-2.5! rounded-lg! border-0! px-3! py-2! text-sm! shadow-md! focus-visible:outline-2! focus-visible:outline-ring! max-sm:has-data-button:flex-wrap! max-sm:gap-y-1.5!",
          // As wide as the mascot (features/live/toast-mood.tsx), so that the text of every pop-up begins at the same place.
          icon: "m-0! h-auto! w-[48px]! justify-center! [&_svg]:m-0!",
          // On a phone the button goes under the text, which would be left a third of the width beside it.
          content: "min-w-0 max-sm:basis-[calc(100%-7rem)]!",
          description: "text-muted-foreground!",
          closeButton:
            "static! order-last size-8! shrink-0 translate-none! transform-none! rounded-md! border-0! bg-transparent! text-muted-foreground! shadow-none! hover:bg-muted!",
          cancelButton: `border! border-border! bg-transparent! text-foreground! hover:bg-muted! ${UNDER_TEXT}`,
          actionButton: `bg-primary! text-primary-foreground! ${UNDER_TEXT}`,
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
