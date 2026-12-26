import type { ComponentProps } from "react";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The one thing a page is for making ("New strategy", "New basket"): the same button, in the same place, on each of them. */
export function PrimaryAction({ children, className, ...props }: Omit<ComponentProps<typeof Button>, "variant" | "size" | "asChild">) {
  return (
    <Button
      size="xl"
      className={cn(
        "gap-[7px] rounded-[14px] px-4 text-[15px] font-semibold duration-150 hover:bg-primary/90 active:not-aria-[haspopup]:translate-y-0 active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 [&_svg:not([class*='size-'])]:size-[18px]",
        className,
      )}
      {...props}
    >
      <PlusIcon aria-hidden="true" />
      {children}
    </Button>
  );
}
