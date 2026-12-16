import { useId, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { IconTile } from "./strategy-ui";

/** Classes of a group of the settings form: a card the section list can scroll to and focus. */
export const STEP_CARD = "flex scroll-mt-16 flex-col gap-5 rounded-2xl border bg-card p-4 outline-none sm:p-5 lg:scroll-mt-2";

/** One card of the settings form: an icon and a title, then its rows. `id` lets the section list jump to it. */
export function Step({ id, title, icon, children, className }: { id?: string; title: string; icon: LucideIcon; children: ReactNode; className?: string }) {
  const titleId = useId();
  return (
    <section id={id} tabIndex={id ? -1 : undefined} aria-labelledby={titleId} className={cn(STEP_CARD, className)}>
      <header className="flex items-center gap-3">
        <IconTile icon={icon} />
        <h3 id={titleId} className="text-base leading-snug font-semibold">
          {title}
        </h3>
      </header>
      {children}
    </section>
  );
}
