import { EllipsisVerticalIcon, PlayIcon, RotateCcwIcon, XIcon } from "lucide-react";
import type { Execution } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useT, type MessageKey } from "@/lib/i18n";

export type RowAction = "retry" | "cancel" | "release";

export function availableActions(ex: Execution): RowAction[] {
  const actions: RowAction[] = [];
  if (ex.status === "held") actions.push("release");
  if (ex.status === "failed") actions.push("retry");
  if (["held", "pending", "quoted", "simulated"].includes(ex.status)) actions.push("cancel");
  return actions;
}

const ACTION_LABEL: Record<RowAction, MessageKey> = { retry: "activity.retry", cancel: "activity.cancel", release: "activity.release" };

/** Retry, cancel or release one transaction. Renders nothing when none of them applies. */
export function ExecutionActions({ execution, onAction }: { execution: Execution; onAction: (ex: Execution, action: RowAction) => void }) {
  const t = useT();
  const actions = availableActions(execution);
  if (actions.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={t("activity.actionsFor")}>
          <EllipsisVerticalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {actions.map((a) => (
          <DropdownMenuItem key={a} variant={a === "cancel" ? "destructive" : "default"} onSelect={() => onAction(execution, a)}>
            {a === "retry" ? <RotateCcwIcon /> : a === "release" ? <PlayIcon /> : <XIcon />}
            {t(ACTION_LABEL[a])}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
