import { useEffect, useRef, type ReactNode } from "react";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { StepState } from "./connect-model";

const MARKER: Record<StepState, string> = {
  done: "bg-success-soft text-success",
  current: "bg-primary text-primary-foreground",
  todo: "bg-muted text-muted-foreground",
};

function Marker({ n, state }: { n: number; state: StepState }) {
  return (
    <span className={cn("grid size-7 shrink-0 place-items-center rounded-full text-xs font-semibold tabular-nums", MARKER[state])} aria-hidden="true">
      {state === "done" ? <CheckIcon className="size-4" /> : n}
    </span>
  );
}

/**
 * One numbered step of the way in. Without `state` it is just open. With it, the step the person is at opens by itself and a finished one
 * folds away, unless the focus is inside; any of them opens by hand.
 */
export function Step({ n, title, state, children }: { n: number; title: string; state?: StepState; children: ReactNode }) {
  const t = useT();
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const node = details.current;
    if (!node) return;
    if (state === "current") node.open = true;
    else if (state === "done" && !node.contains(document.activeElement)) node.open = false;
  }, [state]);

  const body = <div className="flex min-w-0 flex-col gap-3 pt-3 sm:pl-10">{children}</div>;
  if (!state)
    return (
      <li className="min-w-0">
        <span className="flex items-center gap-3 text-sm font-medium">
          <Marker n={n} state="todo" />
          {title}
        </span>
        {body}
      </li>
    );
  return (
    <li className="min-w-0 py-3 first:pt-0 last:pb-0" aria-current={state === "current" ? "step" : undefined}>
      <details ref={details} className="group/step">
        <summary className="flex min-h-control-dense cursor-pointer list-none items-center gap-3 rounded-md text-sm outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/60 [&::-webkit-details-marker]:hidden">
          <Marker n={n} state={state} />
          <span className={cn("min-w-0 flex-1", state === "todo" ? "text-muted-foreground" : "font-medium")}>{title}</span>
          {state === "done" && <span className="text-xs text-success">{t("settings.guide.done")}</span>}
          <ChevronDownIcon
            className="size-4 shrink-0 text-muted-foreground transition-transform group-open/step:rotate-180 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </summary>
        {body}
      </details>
    </li>
  );
}
