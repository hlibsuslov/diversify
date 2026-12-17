import type { ComponentProps, ComponentType, ReactNode } from "react";
import { CheckIcon } from "lucide-react";

/** Any icon drawn like lucide's: our own money icons included. */
export type IconComponent = ComponentType<{ className?: string }>;
import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import { FieldError, FieldLabel } from "@/components/ui/field";
import { ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";

/** Small muted title above a block of content. */
export function Heading({ children, className }: { children: ReactNode; className?: string }) {
  return <h3 className={cn("text-sm font-medium text-muted-foreground", className)}>{children}</h3>;
}

const TONE = {
  primary: "bg-primary/10 text-primary",
  muted: "bg-muted text-muted-foreground",
  warning: "bg-warning-soft text-warning",
  danger: "bg-destructive/10 text-destructive",
} as const;

/** A rounded square holding an icon: the visual anchor of a settings card or a menu item. */
export function IconTile({ icon: Icon, tone = "primary", className }: { icon: IconComponent; tone?: keyof typeof TONE; className?: string }) {
  return (
    <span aria-hidden="true" className={cn("flex size-9 shrink-0 items-center justify-center rounded-xl [&_svg]:size-[1.125rem]", TONE[tone], className)}>
      <Icon />
    </span>
  );
}

export interface Choice<T extends string> {
  value: T;
  label: string;
  /** One line on what picking it means. */
  hint?: string;
  icon?: IconComponent;
  /** Replaces the icon tile, for a logo. */
  leading?: ReactNode;
  disabled?: boolean;
}

/**
 * A group of mutually exclusive choices drawn as cards: icon, label and the consequence in one line.
 * Arrow keys move between them (radio group); a value outside the list shows nothing selected.
 */
export function ChoiceCards<T extends string>({
  value,
  onValueChange,
  choices,
  label,
  columns = choices.length,
  compact = false,
  className,
}: {
  value: string;
  onValueChange: (value: T) => void;
  choices: Choice<T>[];
  /** Accessible name of the group. */
  label: string;
  columns?: number;
  /** One row per choice (logo and label side by side), for short labels without a hint. */
  compact?: boolean;
  className?: string;
}) {
  return (
    <RadioGroupPrimitive.Root
      value={value}
      onValueChange={(v) => onValueChange(v as T)}
      aria-label={label}
      className={cn("grid gap-2", columns >= 3 ? "sm:grid-cols-3" : columns === 2 ? "sm:grid-cols-2" : "", className)}
    >
      {choices.map((c) => {
        const Icon = c.icon;
        return (
          <RadioGroupPrimitive.Item
            key={c.value}
            value={c.value}
            disabled={c.disabled}
            className={cn(
              "group/choice relative flex min-w-0 gap-3 rounded-xl border bg-background p-3 pr-9 text-left outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary/5 data-[state=checked]:ring-1 data-[state=checked]:ring-primary dark:data-[state=checked]:bg-primary/15",
              compact ? "items-center" : "items-start sm:flex-col sm:gap-2.5",
            )}
          >
            {c.leading ??
              (Icon && (
                <span
                  aria-hidden="true"
                  className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground transition-colors group-data-[state=checked]/choice:bg-primary group-data-[state=checked]/choice:text-primary-foreground"
                >
                  <Icon className="size-4" />
                </span>
              ))}
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm leading-snug font-medium">{c.label}</span>
              {c.hint && <span className="text-xs leading-snug text-muted-foreground">{c.hint}</span>}
            </span>
            <RadioGroupPrimitive.Indicator className="absolute top-3 right-3 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <CheckIcon className="size-3" aria-hidden="true" />
            </RadioGroupPrimitive.Indicator>
          </RadioGroupPrimitive.Item>
        );
      })}
    </RadioGroupPrimitive.Root>
  );
}

/**
 * A choice with consequences, as a list of rows: a radio circle, the label and one line on what it means. For choices that
 * are risky with money; short, harmless options use a SegmentedControl instead.
 */
export function RadioRows<T extends string>({
  value,
  onValueChange,
  choices,
  label,
  className,
}: {
  value: string;
  onValueChange: (value: T) => void;
  choices: Choice<T>[];
  /** Accessible name of the group. */
  label: string;
  className?: string;
}) {
  return (
    <RadioGroupPrimitive.Root
      value={value}
      onValueChange={(v) => onValueChange(v as T)}
      aria-label={label}
      className={cn("flex flex-col divide-y overflow-hidden rounded-xl border", className)}
    >
      {choices.map((c) => (
        <RadioGroupPrimitive.Item
          key={c.value}
          value={c.value}
          disabled={c.disabled}
          className="group/radio flex min-w-0 items-start gap-3 px-3.5 py-3 text-left outline-none transition-colors hover:bg-muted/50 focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50 data-[state=checked]:bg-muted/40"
        >
          <span
            aria-hidden="true"
            className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-input transition-colors group-data-[state=checked]/radio:border-primary group-data-[state=checked]/radio:bg-primary"
          >
            <span className="size-1.5 rounded-full bg-primary-foreground opacity-0 transition-opacity group-data-[state=checked]/radio:opacity-100" />
          </span>
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm leading-snug font-medium">{c.label}</span>
            {c.hint && <span className="text-sm leading-snug text-muted-foreground">{c.hint}</span>}
          </span>
        </RadioGroupPrimitive.Item>
      ))}
    </RadioGroupPrimitive.Root>
  );
}

interface RowProps {
  /** Id of the control the label points at; the help and error get ids derived from it. */
  id?: string;
  label: ReactNode;
  /** An info icon or other small control that sits beside the label. */
  labelExtra?: ReactNode;
  /** One line on what the setting does. */
  help?: ReactNode;
  error?: string | undefined;
  /** `side`: label and help on the left, the control on the right (from sm up). `stack`: the control sits below. */
  layout?: "side" | "stack";
  /** Width of the control column in `side` layout. */
  controlClassName?: string;
  className?: string;
  children: ReactNode;
}

/** The unit of the settings form: a label, one line of help, the control, and its inline error. */
export function SettingRow({ id, label, labelExtra, help, error, layout = "side", controlClassName, className, children }: RowProps) {
  const side = layout === "side";
  return (
    <div
      data-invalid={Boolean(error) || undefined}
      className={cn(
        "flex flex-col gap-2.5 data-[invalid=true]:text-destructive",
        side && "sm:grid sm:grid-cols-[minmax(0,1fr)_12rem] sm:items-center sm:gap-x-6 sm:gap-y-1.5",
        className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <FieldLabel htmlFor={id} className="items-center">
          {label}
          {labelExtra}
        </FieldLabel>
        {help && (
          <p id={id ? `${id}-help` : undefined} className="text-xs leading-snug text-pretty text-muted-foreground">
            {help}
          </p>
        )}
      </div>
      <div className={cn("min-w-0", controlClassName)}>{children}</div>
      {error && (
        <FieldError id={id ? `${id}-error` : undefined} className={cn("text-xs", side && "sm:col-start-2")}>
          {error}
        </FieldError>
      )}
    </div>
  );
}

/** The ids a control should reference so screen readers read the help and the error with it. */
export const describedBy = (id: string, hasError: boolean, hasHelp: boolean): string | undefined =>
  hasError ? `${id}-error` : hasHelp ? `${id}-help` : undefined;

/** An option of a segmented control. The library's selected style is primary on a primary tint, which is too faint in dark mode. */
export function SegmentItem({ className, ...props }: ComponentProps<typeof ToggleGroupItem>) {
  return <ToggleGroupItem className={cn("dark:data-[state=on]:text-foreground", className)} {...props} />;
}
