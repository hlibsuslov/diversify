import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { SlidersHorizontalIcon, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * Parts of a filter bar shared by lists: a panel behind a "Filters" button, titled groups inside it, single-choice rows,
 * and the chips that keep every condition in use visible next to the results, each removable on its own.
 *
 * The panel drops from its button where there is room and becomes a dialog on phones and at high zoom, so its one
 * scrolling area always leaves the header (Reset) and the footer (the results button) in view. Nothing inside opens a
 * second overlay: long choices stay inline, so Escape closes exactly one layer.
 */

/** Room for a panel that drops from its button; below this (phones, 200% zoom) the panel is a dialog with the screen's height. */
const ROOMY = "(min-width: 640px) and (min-height: 560px)";

interface FilterPanelProps {
  /** The panel's name, shown as its heading and announced as the dialog's name. */
  title: string;
  /** Conditions set in the panel, shown as a badge on its button. */
  count: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Clears everything the panel holds. */
  onReset: () => void;
  /** Fixed actions under the scrolling groups, such as the button that shows the results. */
  footer: ReactNode;
  children: ReactNode;
  triggerRef?: React.Ref<HTMLButtonElement>;
  /** The button's edge the panel keeps to. */
  align?: "start" | "end";
}

export function FilterPanel({ title, count, open, onOpenChange, onReset, footer, children, triggerRef, align = "start" }: FilterPanelProps) {
  const t = useT();
  const roomy = useMediaQuery(ROOMY);
  const trigger = (
    <Button ref={triggerRef} variant="outline" aria-label={count > 0 ? t("filterBar.buttonActive", { count }) : undefined}>
      <SlidersHorizontalIcon data-icon="inline-start" />
      {t("filterBar.button")}
      {count > 0 && (
        <Badge className="h-4.5 min-w-4.5 rounded-full px-1 tabular-nums" aria-hidden="true">
          {count}
        </Badge>
      )}
    </Button>
  );
  const header = (heading: ReactNode) => (
    <div className={cn("flex shrink-0 items-center justify-between gap-2 border-b py-2 pl-4", roomy ? "pr-2.5" : "pr-14")}>
      {heading}
      <Button variant="ghost" size="sm" disabled={count === 0} onClick={onReset}>
        {t("filterBar.reset")}
      </Button>
    </div>
  );
  const body = (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain p-4">{children}</div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t p-3">{footer}</div>
    </>
  );

  if (!roomy)
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogTrigger asChild>{trigger}</DialogTrigger>
        <DialogContent className="flex max-h-[92dvh] flex-col gap-0 p-0" aria-describedby={undefined}>
          {header(<DialogTitle className="text-base font-medium">{title}</DialogTitle>)}
          {body}
        </DialogContent>
      </Dialog>
    );

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align={align}
        collisionPadding={12}
        className="max-h-(--radix-popover-content-available-height) w-[min(27rem,calc(100vw-1.5rem))] gap-0 overflow-hidden p-0"
        aria-label={title}
      >
        {header(<span className="font-medium">{title}</span>)}
        {body}
      </PopoverContent>
    </Popover>
  );
}

/** A titled group in a filter panel, with an optional local action (Clear) and a note under it. */
export function FilterSection({
  title,
  action,
  note,
  noteId,
  children,
}: {
  title: string;
  action?: ReactNode;
  note?: ReactNode;
  noteId?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset legend cannot share a flex row with the group's Clear action
    <div role="group" aria-labelledby={id} className="flex flex-col gap-3 border-b pb-5 last:border-b-0 last:pb-0">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h3 id={id} className="text-sm font-semibold">
          {title}
        </h3>
        {action}
      </div>
      {children}
      {note && (
        <p id={noteId} className="text-xs text-muted-foreground">
          {note}
        </p>
      )}
    </div>
  );
}

/** "Clear" for one group of a panel, named after it for screen readers. Hidden while the group holds nothing. */
export function ClearGroupButton({ group, active, onClear }: { group: string; active: boolean; onClear: () => void }) {
  const t = useT();
  if (!active) return null;
  return (
    <Button variant="ghost" size="sm" className="-my-1" aria-label={t("filterBar.clearGroup", { group })} onClick={onClear}>
      {t("filterBar.clear")}
    </Button>
  );
}

/** The lit choice keeps normal text and shows itself by border, tint and weight: primary text on the tint misses AA on dark surfaces. */
export function FilterChoice({ className, ...props }: React.ComponentProps<typeof ToggleGroupItem>) {
  return (
    <ToggleGroupItem
      className={cn("data-[state=on]:border-primary data-[state=on]:bg-primary/15 data-[state=on]:font-medium data-[state=on]:text-foreground", className)}
      {...props}
    />
  );
}

/**
 * One value out of a few, as a row of toggles that wraps, with its label above (or beside it with `inline`). Picking the lit
 * one again changes nothing: the "All" or "Any" choice is how the condition comes off.
 */
export function FilterChoices({
  title,
  value,
  onChange,
  children,
  className,
  describedBy,
  inline = false,
}: {
  title: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
  className?: string;
  describedBy?: string;
  inline?: boolean;
}) {
  const id = useId();
  return (
    <div className={cn("flex flex-col gap-2", inline && "sm:flex-row sm:items-baseline sm:gap-3")}>
      <span id={id} className={cn("text-xs font-medium text-muted-foreground", inline && "sm:w-20 sm:shrink-0")}>
        {title}
      </span>
      <ToggleGroup
        type="single"
        variant="outline"
        spacing={1.5}
        value={value}
        onValueChange={(v) => v && onChange(v)}
        aria-labelledby={id}
        aria-describedby={describedBy}
        className={className ?? "w-full flex-wrap"}
      >
        {children}
      </ToggleGroup>
    </div>
  );
}

export interface FilterChip {
  key: string;
  /** What is filtered ("Chain"); left out when the value says it alone ("Favorites"). */
  name?: string;
  value: string;
}

export const chipText = (chip: FilterChip) => (chip.name ? `${chip.name}: ${chip.value}` : chip.value);

/**
 * The conditions in use, next to the results: one chip each ("Chain · Solana"), a cross on each, and one button that
 * clears them all. A removed chip hands keyboard focus to the chip that slid into its place, or to `fallbackFocus`.
 */
export function FilterChips<C extends FilterChip>({
  chips,
  onRemove,
  onClearAll,
  clearLabel,
  fallbackFocus,
}: {
  chips: C[];
  onRemove: (chip: C) => void;
  onClearAll?: () => void;
  clearLabel?: string;
  fallbackFocus?: RefObject<HTMLElement | null>;
}) {
  const t = useT();
  const listRef = useRef<HTMLUListElement>(null);
  const refocus = useRef<number | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a chip is gone, which is when the count drops
  useEffect(() => {
    const at = refocus.current;
    if (at === null) return;
    refocus.current = null;
    // On a slow device the list redraws late, after the owner may have moved on (into the filter panel, say): focus is
    // handed on only while it is still with the chips, or lost with the removed one.
    const active = document.activeElement;
    if (active && active !== document.body && !listRef.current?.contains(active)) return;
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>("button");
    (buttons && buttons.length > 0 ? buttons[Math.min(at, buttons.length - 1)] : fallbackFocus?.current)?.focus();
  }, [chips.length, fallbackFocus]);

  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
      <ul ref={listRef} aria-label={t("filterBar.active")} className="flex max-w-full flex-wrap items-center gap-1.5">
        {chips.map((chip, i) => (
          <li key={chip.key} className="max-w-full">
            <button
              type="button"
              aria-label={t("filterBar.remove", { label: chipText(chip) })}
              onClick={() => {
                refocus.current = i;
                onRemove(chip);
              }}
              className="group/chip inline-flex h-7 max-w-full items-center gap-1 rounded-full border border-border bg-secondary pr-1.5 pl-3 text-xs text-secondary-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <span className="truncate">
                {chip.name && <span className="text-muted-foreground">{chip.name} · </span>}
                <span className="font-medium">{chip.value}</span>
              </span>
              <XIcon className="size-3.5 shrink-0 text-muted-foreground group-hover/chip:text-foreground" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      {onClearAll && clearLabel && (
        <Button variant="ghost" size="sm" onClick={onClearAll}>
          {clearLabel}
        </Button>
      )}
    </div>
  );
}
