import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The soft, rounded surface that groups one thing on a screen. */
export function Surface({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("rounded-3xl bg-card ring-1 ring-foreground/10", className)} {...props} />;
}

/** Section title on the left (with an optional one-line subtitle), one quiet action on the right. */
export function SectionHead({
  title,
  description,
  action,
  id,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  id?: string;
  className?: string;
}) {
  const heading = (
    <h2 id={id} className="text-xl font-semibold tracking-tight">
      {title}
    </h2>
  );
  return (
    <div className={cn("flex min-h-9 items-center justify-between gap-3", className)}>
      {description ? (
        <div className="flex min-w-0 flex-col gap-0.5">
          {heading}
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
      ) : (
        heading
      )}
      {action}
    </div>
  );
}
