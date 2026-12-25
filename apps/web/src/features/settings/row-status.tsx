import { useSyncExternalStore } from "react";
import { CheckIcon } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * What happened to a setting that applies at once (a switch, a select), said in its own row: Saving…, Saved, or Couldn't
 * save with a way to try again. Kept outside the component, because a save can remount the card the row is in. The error
 * toast stays: this is where the eye already is, not a replacement for it.
 */
type Entry = { state: "saving" | "saved" | "failed"; retry: () => void };

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const SAVED_FOR_MS = 2500;

function put(id: string, entry: Entry | null) {
  clearTimeout(timers.get(id));
  if (entry) entries.set(id, entry);
  else entries.delete(id);
  for (const l of listeners) l();
}

/** Runs one instant save and reports it in the row `id`. Rejects as the save does, so a dialog waiting on it stays open. */
export function trackRow<T>(id: string, save: () => Promise<T>): Promise<T> {
  const retry = () => void trackRow(id, save).catch(() => undefined);
  put(id, { state: "saving", retry });
  return save().then(
    (value) => {
      put(id, { state: "saved", retry });
      timers.set(
        id,
        setTimeout(() => put(id, null), SAVED_FOR_MS),
      );
      return value;
    },
    (error: unknown) => {
      put(id, { state: "failed", retry });
      throw error;
    },
  );
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export function RowStatus({ id, className }: { id: string; className?: string }) {
  const t = useT();
  const entry = useSyncExternalStore(
    subscribe,
    () => entries.get(id),
    () => undefined,
  );
  if (!entry) return null;
  return (
    <span role="status" className={cn("flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground", className)}>
      {entry.state === "saving" && (
        <>
          <Spinner className="size-3.5" />
          {t("settings.shell.row.saving")}
        </>
      )}
      {entry.state === "saved" && (
        <span className="flex items-center gap-1 text-success">
          <CheckIcon className="size-3.5" aria-hidden="true" />
          {t("settings.shell.row.saved")}
        </span>
      )}
      {entry.state === "failed" && (
        <>
          <span className="text-destructive">{t("settings.shell.row.failed")}</span>
          <button
            type="button"
            onClick={entry.retry}
            className="rounded-sm font-medium text-link underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            {t("settings.shell.row.retry")}
          </button>
        </>
      )}
    </span>
  );
}
