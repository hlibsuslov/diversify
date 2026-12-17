import { useTheme } from "@/lib/theme";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react";

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme } = useTheme();

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group font-sans!"
      gap={2}
      icons={{
        success: <CircleCheckIcon className="size-[17px] text-success" />,
        info: <InfoIcon className="size-[17px] text-info" />,
        warning: <TriangleAlertIcon className="size-[17px] text-warning" />,
        error: <OctagonXIcon className="size-[17px] text-danger" />,
        loading: <Loader2Icon className="size-[17px] animate-spin text-info" />,
      }}
      style={
        {
          "--normal-bg": "var(--background)",
          "--normal-bg-hover": "var(--muted)",
          "--normal-text": "var(--foreground)",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast:
            "gap-x-3! rounded-none! border-0! bg-background! px-2! py-2! text-sm! shadow-none! focus-visible:outline-2! focus-visible:outline-ring! [[data-visible=true]+&]:border-b! [[data-visible=true]+&]:border-border/70!",
          content: "min-w-0",
          description: "text-muted-foreground!",
          closeButton:
            "static! order-last size-8! shrink-0 translate-none! transform-none! rounded-md! border-0! bg-transparent! text-muted-foreground! shadow-none! hover:bg-muted!",
          cancelButton: "bg-transparent! text-muted-foreground! hover:bg-muted!",
          actionButton: "bg-primary! text-primary-foreground!",
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
