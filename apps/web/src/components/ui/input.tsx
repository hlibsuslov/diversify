import type * as React from "react";
import { cn } from "cn";
import { CONTROL_HEIGHT, type ControlSize } from "@/components/ui/control-size";

function Input({ className, type, size = "default", ...props }: Omit<React.ComponentProps<"input">, "size"> & { size?: ControlSize }) {
  return (
    <input
      type={type}
      data-slot="input"
      data-size={size}
      className={cn(
        "w-full min-w-0 rounded-lg border border-input bg-transparent px-3 py-1 text-base transition-[color,background-color,border-color,box-shadow] outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 read-only:bg-muted/40 aria-invalid:border-destructive aria-invalid:focus-visible:ring-destructive/20 md:text-sm dark:bg-input/30 dark:read-only:bg-input/20 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50",
        CONTROL_HEIGHT[size],
        className,
      )}
      {...props}
    />
  );
}

export { Input };
