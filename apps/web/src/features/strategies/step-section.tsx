import { useId, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { IconTile } from "./strategy-ui";

/** One card of the settings form: an icon, a title, a line on what it decides, then its rows. */
export function Step({ title, description, icon, children }: { title: string; description?: string; icon: LucideIcon; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-5 rounded-2xl border bg-card p-4 sm:p-5">
      <header className="flex items-start gap-3">
        <IconTile icon={icon} />
        <div className="flex min-w-0 flex-col gap-0.5 pt-px">
          <h3 id={id} className="text-base leading-snug font-semibold">
            {title}
          </h3>
          {description && <p className="text-sm text-pretty text-muted-foreground">{description}</p>}
        </div>
      </header>
      {children}
    </section>
  );
}
