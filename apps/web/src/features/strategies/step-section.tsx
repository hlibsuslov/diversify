import { useId, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * One decision of the strategy form: a title with an optional mode switch at the end of its line, then plain controls. The
 * decisions share one surface, separated by hairlines; `id` lets the summary rail jump to it and focus it.
 */
export function Decision({
  id,
  title,
  aside,
  children,
  className,
}: {
  id?: string;
  title: string;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const titleId = useId();
  return (
    <section
      id={id}
      tabIndex={id ? -1 : undefined}
      aria-labelledby={titleId}
      className={cn("flex scroll-mt-4 flex-col gap-4 px-4 py-5 outline-none sm:px-6 sm:py-6 in-[[data-strategy-settings-panel]]:p-0!", className)}
    >
      <header className="flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 id={titleId} className="text-base leading-snug font-semibold in-[[data-strategy-settings-panel]]:text-xl">
          {title}
        </h3>
        {aside}
      </header>
      {children}
    </section>
  );
}

/** Content that appears when a choice reveals it: a short fade and lift, none under reduced motion. */
export function Reveal({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("animate-in fade-in-0 slide-in-from-top-1 duration-200 motion-reduce:animate-none", className)}>{children}</div>;
}
