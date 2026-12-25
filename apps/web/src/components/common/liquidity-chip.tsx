import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import type { LiquidityView, LookupState } from "@/hooks/use-liquidity";
import { formatCompactUsd, formatPct, timeAgo } from "@/lib/format";
import { type Translate, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { tradabilityStatusKey } from "@diversify/shared";
import { type ChipModel, type ChipTone, chipLabel, chipText, ladderRows, lookupChipModel, sizeText } from "./liquidity-chip-model";
import { type StatusWords, statusWords } from "./liquidity-status-words";

/** The dot says the grade at a glance; the words beside it say the same, so colour is never the only signal. */
export const LIQUIDITY_DOT: Record<ChipTone, string> = {
  deep: "bg-success",
  ok: "bg-success/55",
  thin: "bg-warning",
  none: "bg-danger",
  closed: "bg-info",
  unknown: "bg-muted-foreground/40",
  stale: "bg-muted-foreground/40",
  beyond: "bg-muted-foreground/40",
  between: "bg-muted-foreground/40",
  failed: "bg-muted-foreground/40",
  measuring: "animate-pulse bg-muted-foreground/60 motion-reduce:animate-none",
};

const CHIP = "h-6 max-w-full gap-1.5 rounded-full px-2 text-xs font-normal";

/**
 * A buy that doesn't fill says why and what to do. Only for "none" from a status that says so: "thin" fills within the limit (its
 * table says enough), a size that fills but costs over the limit has its cost in the table, and "thin" statuses at the size
 * (impact over the assessment's limit) are the table's no-fill rows.
 */
export function noFillAdvice(profile: LiquidityView | undefined, model: Pick<ChipModel, "tone">, t: Translate): StatusWords | null {
  if (!profile || model.tone !== "none") return null;
  const covering = profile.steps.find((s) => s.usd >= profile.buyUsd);
  if (!covering || covering.costPct !== null) return null;
  const key = tradabilityStatusKey(covering.status);
  return key === "thin" ? null : statusWords(key, t, profile.chain);
}

/** `name`: the status's own label when the chip knows why nothing fills ("No market here"), so one state has one name everywhere. */
function Words({ model, name: own }: { model: ChipModel; name?: string | undefined }) {
  const t = useT();
  const text = chipText(model, t);
  const name = own ?? text.name;
  const detail = own ? null : text.detail;
  return (
    <>
      <span
        aria-hidden="true"
        className={cn("size-2 shrink-0 rounded-full", LIQUIDITY_DOT[model.tone], model.refreshing && "animate-pulse motion-reduce:animate-none")}
      />
      <span className={cn("truncate", model.muted ? "text-muted-foreground" : "font-medium text-foreground")}>{name}</span>
      {detail && <span className="truncate text-muted-foreground">· {detail}</span>}
    </>
  );
}

/**
 * The chip's dot and words without the chip, for a row that is itself the control (a picker's option): nothing in it opens.
 */
export function LiquidityLabel({ profile, state, className }: { profile: LiquidityView | undefined; state: LookupState; className?: string }) {
  const t = useT();
  if (state === "loading") return <Skeleton aria-hidden="true" className={cn("h-4 w-20", className)} />;
  const model = lookupChipModel(profile, state);
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5 text-xs", className)}>
      <span className="sr-only">{t("liquidity.aria", { label: chipLabel(model, t) })}</span>
      <span aria-hidden="true" className="contents">
        <Words model={model} />
      </span>
    </span>
  );
}

/**
 * One look at a token's liquidity: a coloured dot and a short label ("Deep · up to $10K", "Thin · $100 max", "Measuring…"). While a
 * token is measured again its last profile stays, the dot pulsing, with its age once it is older than six hours. A
 * measured token opens a small table on hover, focus or tap: what a buy costs at each size, how far it was tested, and pool size
 * and volume as context only. `loading`: the profile is still on its way.
 */
export function LiquidityChip({ profile, loading = false, className }: { profile: LiquidityView | undefined; loading?: boolean; className?: string }) {
  const t = useT();
  if (!profile && loading) return <Skeleton aria-hidden="true" className={cn("h-6 w-28 rounded-full", className)} />;
  // The server has a profile for every token it knows, measured or not: none at all is a question that got no answer.
  const model = lookupChipModel(profile, profile ? "ready" : "failed");
  const advice = noFillAdvice(profile, model, t);
  const label = t("liquidity.aria", { label: advice?.label ?? chipLabel(model, t) });
  if (!profile || profile.steps.length === 0) {
    return (
      // Nothing to open: the label is all there is.
      <span role="img" aria-label={label} className={cn("inline-flex items-center border border-border bg-background dark:bg-input/30", CHIP, className)}>
        <Words model={model} name={advice?.label} />
      </span>
    );
  }
  return <Ladder profile={profile} model={model} advice={advice} label={label} className={className} />;
}

function Ladder({
  profile,
  model,
  advice,
  label,
  className,
}: {
  profile: LiquidityView;
  model: ChipModel;
  advice: StatusWords | null;
  label: string;
  className?: string | undefined;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // Hovering over the chip, or tabbing to it, shows the table without taking focus from what the person is doing; a click, a tap
  // or Enter pins it until it is dismissed.
  const via = useRef<"hover" | "pin">("pin");
  const timer = useRef<number | undefined>(undefined);
  /** Focus coming back to the chip as the table closes is not the person tabbing to it. */
  const returning = useRef(false);
  const cancelClose = () => window.clearTimeout(timer.current);
  const closeSoon = () => {
    cancelClose();
    timer.current = window.setTimeout(() => via.current === "hover" && setOpen(false), 120);
  };
  const look = () => {
    cancelClose();
    if (!open) {
      via.current = "hover";
      setOpen(true);
    }
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <Popover open={open} onOpenChange={(o) => !o && setOpen(false)}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-label={label}
          className={cn(CHIP, "relative after:absolute after:inset-x-0 after:-inset-y-1 pointer-coarse:after:-inset-y-2.5", className)}
          onPointerEnter={(e) => e.pointerType === "mouse" && look()}
          onPointerLeave={closeSoon}
          onFocus={(e) => !returning.current && e.currentTarget.matches(":focus-visible") && look()}
          onBlur={closeSoon}
          onClick={(e) => {
            // The popover is toggled here, not by the trigger: a click on a table that hovering opened keeps it open.
            e.preventDefault();
            cancelClose();
            if (open && via.current === "hover") via.current = "pin";
            else {
              via.current = "pin";
              setOpen(!open);
            }
          }}
        >
          <Words model={model} name={advice?.label} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        aria-label={label}
        className="w-64 max-w-[calc(100vw-1rem)] gap-2 p-3 text-xs"
        onPointerEnter={cancelClose}
        onPointerLeave={closeSoon}
        onOpenAutoFocus={(e) => via.current === "hover" && e.preventDefault()}
        onCloseAutoFocus={(e) => {
          returning.current = true;
          window.setTimeout(() => {
            returning.current = false;
          }, 0);
          if (via.current === "hover") e.preventDefault();
        }}
      >
        <p className="text-sm font-medium">{advice?.label ?? chipLabel(model, t)}</p>
        {advice && advice.tone === "attention" && (
          <p className="text-foreground">
            {advice.meaning} {advice.todo}
          </p>
        )}
        <LiquidityTable profile={profile} />
      </PopoverContent>
    </Popover>
  );
}

/**
 * What a buy costs at each measured size, how far it was tested and when, with pool size and volume as context only. `marked`
 * (default): the size that covers this buy stands out and the others are quieter. `caption: false`: the caller has a heading.
 */
export function LiquidityTable({ profile, marked = true, caption = true }: { profile: LiquidityView; marked?: boolean; caption?: boolean }) {
  const t = useT();
  const rows = ladderRows(profile.steps, profile.buyUsd);
  const pools = profile.poolsUsd !== null ? `${t("liquidity.pools")} ${formatCompactUsd(profile.poolsUsd)}` : null;
  const volume = profile.volume24hUsd !== null ? `${t("liquidity.volume")} ${formatCompactUsd(profile.volume24hUsd)}` : null;
  const context = [pools, volume].filter(Boolean).join(" · ");
  return (
    <>
      <table className="w-full tabular-nums">
        <caption className={caption ? "pb-1 text-left text-muted-foreground" : "sr-only"}>{t("liquidity.cost")}</caption>
        <tbody>
          {rows.map((r) => (
            <tr key={r.usd} className={marked ? (r.covers ? "font-medium" : "text-muted-foreground") : "font-normal"}>
              <th scope="row" className={cn("py-0.5 text-left font-[inherit]", !marked && "font-normal")}>
                {sizeText(r.usd)}
              </th>
              <td className={cn("py-0.5 text-right", r.dear && "text-warning")}>
                {r.costPct !== null ? formatPct(r.costPct, { digits: r.costPct < 1 ? 2 : 1 }) : r.closed ? t("liquidity.closedRow") : t("liquidity.noFill")}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-col gap-1 text-muted-foreground">
        <p>
          {profile.testedUpToUsd !== null && <>{t("liquidity.tested", { usd: sizeText(profile.testedUpToUsd) })} · </>}
          {t("liquidity.checked", { when: timeAgo(profile.checkedAt) })}
        </p>
        {profile.session === "closed" && <p>{t("liquidity.offSession")}</p>}
        {context && (
          <p>
            {t("liquidity.context")}: {context}
          </p>
        )}
        {profile.marketMaker && <p>{t("liquidity.marketMaker")}</p>}
      </div>
    </>
  );
}
