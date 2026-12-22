import { useEffect, useId, useState, type ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** How long the details take to open or fold; matches duration-200 below. */
const FOLD_MS = 200;

/**
 * The row frame: the whole line is one disclosure button that opens the entry's details in place, under the row; the last
 * 32 px column holds its chevron. `instantClose` folds without the animation, for when another row opens instead, so the
 * page can keep the clicked row where it was.
 */
export function FeedRow({
  open,
  instantClose = false,
  onToggle,
  line,
  details,
  testId,
  action,
}: {
  open: boolean;
  instantClose?: boolean;
  onToggle: (button: HTMLElement) => void;
  line: ReactNode;
  details: ReactNode;
  testId?: string;
  /** A control of the row's own (approve): beside the disclosure, never inside it. */
  action?: ReactNode;
}) {
  const buttonId = useId();
  const panelId = useId();
  return (
    <li data-feed-row={testId}>
      <div className="-mx-2 flex items-center gap-2 rounded-lg px-2 transition-colors has-[>button:hover]:bg-muted/50">
        <button
          id={buttonId}
          type="button"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={(e) => onToggle(e.currentTarget)}
          className="flex min-h-16 w-full min-w-0 items-center gap-1 rounded-md py-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {line}
          <span className="flex w-8 shrink-0 items-center justify-center text-muted-foreground" aria-hidden="true">
            <ChevronDownIcon className={cn("size-4 transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")} />
          </span>
        </button>
        {action}
      </div>
      <Fold id={panelId} labelledBy={buttonId} open={open} instant={instantClose}>
        {details}
      </Fold>
    </li>
  );
}

/**
 * The details under a row, indented to the text column. Mounted only while open or folding, so an entry's steps load when
 * someone looks at them; height and opacity glide in and out, and not at all with reduced motion.
 */
function Fold({ id, labelledBy, open, instant, children }: { id: string; labelledBy: string; open: boolean; instant: boolean; children: ReactNode }) {
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  if (!open && shown && instant) setShown(false);
  useEffect(() => {
    if (open || !shown) return;
    const timer = setTimeout(() => setShown(false), FOLD_MS);
    return () => clearTimeout(timer);
  }, [open, shown]);
  if (!shown) return null;
  return (
    <section
      id={id}
      aria-labelledby={labelledBy}
      data-slot="activity-details"
      inert={!open}
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
        open ? "grid-rows-[1fr] opacity-100 starting:grid-rows-[0fr] starting:opacity-0" : "grid-rows-[0fr] opacity-0",
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <div className="mb-3 ml-13 rounded-lg bg-muted/40 p-3 text-sm sm:p-4">{children}</div>
      </div>
    </section>
  );
}
