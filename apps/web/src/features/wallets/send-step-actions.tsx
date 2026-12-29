import type { ReactNode } from "react";
import { DIALOG_FOOTER_ACTIONS, DIALOG_FOOTER_HALVES } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/** The fixed bottom strip with the step's actions: they stay in view while a long list scrolls. */
export function StepActions({ children }: { children: ReactNode }) {
  return (
    <div
      className={cn(
        "sticky -bottom-4 z-10 -mx-4 -mb-4 mt-2 flex flex-wrap items-center justify-end gap-2 rounded-b-xl border-t bg-popover px-4 py-3",
        DIALOG_FOOTER_ACTIONS,
        DIALOG_FOOTER_HALVES,
      )}
    >
      {children}
    </div>
  );
}
