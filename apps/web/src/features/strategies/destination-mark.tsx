import { cn } from "@/lib/utils";

/**
 * The small mark at the start of a saved address in the destination picker: the first letter of its name in a neutral circle.
 * A placeholder slot: address-book icons replace it with their avatar.
 */
export function DestinationMark({ label, className }: { label: string; className?: string }) {
  const letter = [...label.trim()][0]?.toUpperCase() ?? "?";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-[0.6875rem] leading-none font-semibold text-muted-foreground ring-1 ring-foreground/5",
        className,
      )}
    >
      {letter}
    </span>
  );
}
