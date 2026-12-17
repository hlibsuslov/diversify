import type * as React from "react";
import { cn } from "cn";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";

/**
 * Closes a dialog, panel or notice: a 36 px square with an 18 px cross, centred in it, and a 44 px pointer target.
 * Not for clearing a field (a small cross inside the field) or removing an item (Trash2Icon, named "Remove …").
 * Its accessible name is "Close" unless `aria-label` says what closes.
 */
function CloseButton({ className, ...props }: React.ComponentProps<typeof Button>) {
  const t = useT();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={t("common.close")}
      className={cn("relative text-muted-foreground hover:text-foreground after:absolute after:-inset-1 [&_svg:not([class*='size-'])]:size-[18px]", className)}
      {...props}
    >
      <XIcon aria-hidden="true" />
    </Button>
  );
}

export { CloseButton };
