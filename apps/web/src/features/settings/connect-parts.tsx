import { useId, type ComponentType, type ReactNode, type SVGProps } from "react";
import type { PasteLine } from "@diversify/shared";
import type { Mood } from "@diversify/shared/mascot";
import { CheckIcon } from "lucide-react";
import { RadioGroup } from "radix-ui";
import { CommandLine } from "@/components/common/command-line";
import { CopyButton } from "@/components/common/copy-button";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { Mascot } from "@/components/common/mascot";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export interface Choice<T extends string> {
  value: T;
  label: string;
  hint?: string;
  /** A line icon, or the path of a brand mark under public/services. */
  icon?: ComponentType<SVGProps<SVGSVGElement>> | string;
}

/** One question with a few answers as tiles: radio semantics, arrows move and choose. */
export function Choices<T extends string>({
  label,
  value,
  options,
  onChange,
  compact,
}: {
  label: string;
  value: T;
  options: readonly Choice<T>[];
  onChange: (value: T) => void;
  /** Many short answers: two to a row on a phone. */
  compact?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <span id={id} className="text-sm font-medium">
        {label}
      </span>
      <RadioGroup.Root
        aria-labelledby={id}
        value={value}
        onValueChange={(v) => onChange(v as T)}
        className={cn("grid gap-2", compact ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))]")}
      >
        {options.map(({ value: option, label: name, hint, icon: Icon }) => (
          <RadioGroup.Item
            key={option}
            value={option}
            className="group flex min-h-control-form min-w-0 items-center gap-2.5 rounded-xl border border-border px-3 py-2 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/60 data-[state=checked]:border-primary/50 data-[state=checked]:bg-primary/10"
          >
            {typeof Icon === "string" ? (
              <img src={Icon} alt="" className="size-5 shrink-0 rounded" />
            ) : (
              Icon && <Icon className="size-[1.125rem] shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm font-medium">{name}</span>
              {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
            </span>
            <CheckIcon
              className={cn("size-4 shrink-0 text-link opacity-0 group-data-[state=checked]:opacity-100", compact && "max-sm:hidden")}
              aria-hidden="true"
            />
          </RadioGroup.Item>
        ))}
      </RadioGroup.Root>
    </div>
  );
}

/** Something to paste: a terminal line, or text for the file named over it (`caption` when it is no file). */
export function PasteBlock({ line, label, caption }: { line: PasteLine; label: string; caption?: string }) {
  const t = useT();
  if (line.file === null && !caption) return <CommandLine command={line.text} label={label} />;
  return (
    <figure aria-label={label} className="overflow-hidden rounded-lg border">
      <figcaption className="flex items-center justify-between gap-3 border-b bg-muted/50 py-1 pr-1 pl-3">
        <span className="min-w-0 truncate text-xs font-medium text-muted-foreground" translate={caption ? undefined : "no"}>
          {caption ?? line.file}
        </span>
        <CopyButton value={line.text} label={`${t("common.copy")}: ${label}`} className="size-control-dense" />
      </figcaption>
      <pre
        className="px-3 py-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere sm:text-[0.8125rem]"
        translate={caption ? undefined : "no"}
      >
        {line.text}
      </pre>
    </figure>
  );
}

/** For a button that leaves with what it did: the focus goes on to the step the person is at now. */
export const focusStep = () =>
  requestAnimationFrame(() => document.querySelector<HTMLElement>('#connect [aria-current="step"] summary')?.focus({ preventScroll: true }));

/** What is being waited for, in the step that waits. An address may take hours to answer: `connect` plays one round, then stands. */
export function Waiting({ mood = "login", children }: { mood?: Mood; children: ReactNode }) {
  return (
    <p className="flex items-center gap-3 text-sm text-muted-foreground">
      <Mascot mood={mood} live={mood === "connect" ? "once" : true} className="-my-1.5 -ml-1 size-12" />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </p>
  );
}

/** The one polite status of the guide: says what changed, wherever on the page it happened. */
export const Announce = ({ text }: { text: string }) => (
  <p aria-live="polite" aria-atomic="true" className="sr-only">
    {text}
  </p>
);

export function Connected({ name, action }: { name: string; action: ReactNode }) {
  const t = useT();
  return (
    <div className="flex animate-in flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-muted px-4 py-3 fade-in">
      <Mascot mood="hello" live className="-my-2 -ml-2 size-18" />
      <p className="flex min-w-0 flex-1 basis-36 items-center gap-1.5 text-sm font-semibold">
        <CheckIcon className="size-4 shrink-0 text-success" aria-hidden="true" />
        <span className="min-w-0 wrap-anywhere">{t("settings.guide.connected", { client: name })}</span>
      </p>
      {action}
    </div>
  );
}

export function NothingHappens({ items }: { items: readonly { sign: string; answer: string }[] }) {
  const t = useT();
  return (
    <ExpandableDetails summary={t("settings.guide.stuck")}>
      <dl className="flex flex-col gap-2.5 text-sm">
        {items.map((item) => (
          <div key={item.sign} className="flex flex-col gap-0.5">
            <dt className="font-medium wrap-anywhere">{item.sign}</dt>
            <dd className="text-muted-foreground">{item.answer}</dd>
          </div>
        ))}
      </dl>
    </ExpandableDetails>
  );
}
