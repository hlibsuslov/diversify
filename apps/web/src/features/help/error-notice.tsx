import { useRef, useState, type PointerEvent, type ReactNode, type RefObject } from "react";
import { Link, useLocation } from "react-router";
import { CircleSlashIcon, HandIcon, RotateCwIcon } from "lucide-react";
import {
  ERROR_FIX_PATH,
  errorCodeInfo,
  errorCodePath,
  groupErrors,
  UNKNOWN_ERROR_CODE,
  type ChainKey,
  type ErrorNext,
  type ErrorOccurrence,
} from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { CopyButton } from "@/components/common/copy-button";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { Mascot } from "@/components/common/mascot";
import { Modal } from "@/components/common/modal";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatDateTime } from "@/lib/format";
import { useLocale, useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { cn } from "@/lib/utils";
import { errorCodeText } from "./error-code-text";
import { FAMILY_ICON } from "./error-look";

/** How long the pointer rests before a hover opens the popover, and how long it may wander off before it closes. */
const OPEN_DELAY_MS = 150;
const CLOSE_DELAY_MS = 200;

export interface ErrorNoticeProps {
  /** The public code (DVF-…); null or unknown reads as "Unrecognised error". */
  code: string | null | undefined;
  /** The original texts, newest first: shown folded away in the details. */
  details?: readonly string[];
  /** How many times it happened, on which chains, from when to when (a group of repeats). */
  count?: number;
  chains?: readonly ChainKey[];
  firstAt?: string | null;
  lastAt?: string | null;
  /** inline: icon and title; icon: the icon alone (a dense line); block: title with its cause under it. */
  variant?: "inline" | "icon" | "block";
  /** muted: the thing did not fail (it waits); the title is quiet whatever the code. */
  tone?: "auto" | "muted";
  /** The attempt has ended (failed, skipped, cancelled): nothing retries it, whatever its kind. */
  over?: boolean;
  className?: string;
}

/** What comes next for this one: the catalog's word, except that an attempt that has ended is not retried any more. */
export const nextOf = (next: ErrorNext, over: boolean): ErrorNext => (over && next === "retries" ? "stopped" : next);

/** The title's colour: amber while it sorts itself out, red when it stopped or waits for the owner. */
const colorOf = (next: ErrorNext, tone: "auto" | "muted") => (tone === "muted" ? "text-muted-foreground" : next === "retries" ? "text-warning" : "text-danger");

/**
 * One failure as the owner reads it: an icon for the kind of trouble and a plain title. Hover (or tap, or focus) shows the cause
 * and whether the engine retries by itself; Details opens what happened, what comes next, how to fix it and the original message,
 * the code last (docs/design/error-display.md).
 */
export function ErrorNotice({
  code,
  details = [],
  count = 1,
  chains = [],
  firstAt,
  lastAt,
  variant = "inline",
  tone = "auto",
  over = false,
  className,
}: ErrorNoticeProps) {
  const t = useT();
  const { locale } = useLocale();
  const info = errorCodeInfo(code);
  const text = errorCodeText(info.code, locale);
  const Icon = FAMILY_ICON[info.family];
  // An error no rule knows says more in its own words than "Unrecognised error".
  const title = info.code === UNKNOWN_ERROR_CODE && details[0] ? serverText(details[0]) : text.title;

  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  const next = nextOf(info.next, over);
  const color = colorOf(next, tone);
  const trigger = useRef<HTMLButtonElement>(null);
  const hovering = useRef(false);
  // Opened by the pointer resting on it: closing must not move the focus to the trigger either.
  const byHover = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const later = (fn: () => void, ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(fn, ms);
  };
  // A mouse opens it on hover; a touch or a click toggles it, and a click on a hover-opened one keeps it open.
  const enter = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    hovering.current = true;
    later(() => {
      byHover.current = true;
      setOpen(true);
    }, OPEN_DELAY_MS);
  };
  const leave = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    hovering.current = false;
    later(() => setOpen(false), CLOSE_DELAY_MS);
  };
  const stay = (e: PointerEvent) => {
    if (e.pointerType === "mouse") clearTimeout(timer.current);
  };

  const repeat = count > 1 ? <span className="shrink-0 tabular-nums text-muted-foreground">×{count}</span> : null;
  const where = chains.length > 0 ? <span className="min-w-0 truncate text-muted-foreground">{chains.map(chainShortName).join(", ")}</span> : null;

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(value) => {
          if (!value && hovering.current) return;
          clearTimeout(timer.current);
          if (value) byHover.current = false;
          setOpen(value);
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            data-testid="error-notice"
            ref={trigger}
            data-code={info.code}
            data-next={next}
            aria-label={variant === "icon" ? title : undefined}
            onPointerEnter={enter}
            onPointerLeave={leave}
            className={cn(
              "group/err inline-flex max-w-full min-w-0 items-start gap-1.5 rounded-md text-left outline-none focus-visible:bg-muted",
              color,
              className,
            )}
          >
            <Icon className={cn("shrink-0", variant === "block" ? "mt-0.5 size-4" : "mt-px size-3.5")} aria-hidden="true" />
            {variant !== "icon" && (
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                  <span className="min-w-0 font-medium [overflow-wrap:anywhere] underline decoration-current/30 decoration-dotted underline-offset-4 group-hover/err:decoration-current/70 line-clamp-2">
                    {title}
                  </span>
                  {repeat}
                  {where && (
                    <>
                      <span aria-hidden="true" className="text-muted-foreground">
                        ·
                      </span>
                      {where}
                    </>
                  )}
                </span>
                {variant === "block" && <span className="text-muted-foreground">{text.meaning}</span>}
              </span>
            )}
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-72 gap-2"
          onPointerEnter={stay}
          onPointerLeave={leave}
          // A hover must not pull focus away from where the owner is.
          onOpenAutoFocus={(e) => {
            if (hovering.current) e.preventDefault();
          }}
          onCloseAutoFocus={(e) => {
            if (byHover.current) e.preventDefault();
            byHover.current = false;
          }}
          // Escape closes it even while the pointer rests on the trigger.
          onEscapeKeyDown={() => {
            hovering.current = false;
          }}
          data-testid="error-popover"
          aria-label={text.title}
        >
          <p className="flex items-start gap-2 font-medium">
            <Icon className={cn("mt-0.5 size-4 shrink-0", color)} aria-hidden="true" />
            {text.title}
          </p>
          <p className="text-muted-foreground">{text.meaning}</p>
          <div className="flex items-center justify-between gap-2">
            <Retries next={next} />
            <Button
              variant="link"
              size="xs"
              className="px-0"
              onClick={() => {
                hovering.current = false;
                setOpen(false);
                setSheet(true);
              }}
            >
              {t("help.errors.details")}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      <ErrorDetails
        open={sheet}
        onOpenChange={setSheet}
        code={info.code}
        next={next}
        color={color}
        returnFocus={trigger}
        details={details}
        count={count}
        chains={chains}
        firstAt={firstAt ?? null}
        lastAt={lastAt ?? null}
      />
    </>
  );
}

const NEXT = {
  retries: { icon: RotateCwIcon, label: "help.errors.retries", text: "help.errors.nextRetry" },
  stopped: { icon: CircleSlashIcon, label: "help.errors.over", text: "help.errors.nextOver" },
  needs_you: { icon: HandIcon, label: "help.errors.needsYou", text: "help.errors.nextWait" },
} as const;

function Retries({ next }: { next: ErrorNext }) {
  const t = useT();
  const Icon = NEXT[next].icon;
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs", next === "needs_you" ? "font-medium text-foreground" : "text-muted-foreground")}>
      <Icon className="size-3" aria-hidden="true" />
      {t(NEXT[next].label)}
    </span>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      <div className="text-sm">{children}</div>
    </section>
  );
}

/** The details of one error (or a group of repeats): what, next, fix, where, how often, then the original message and the code. */
function ErrorDetails({
  open,
  onOpenChange,
  code,
  next,
  color,
  returnFocus,
  details,
  count,
  chains,
  firstAt,
  lastAt,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  code: string;
  next: ErrorNext;
  color: string;
  /** Where the focus goes back when it closes: the notice, also when Details was opened from a popover that is gone. */
  returnFocus: RefObject<HTMLButtonElement | null>;
  details: readonly string[];
  count: number;
  chains: readonly ChainKey[];
  firstAt: string | null;
  lastAt: string | null;
}) {
  const t = useT();
  const { locale } = useLocale();
  const { pathname, search, hash } = useLocation();
  const info = errorCodeInfo(code);
  const text = errorCodeText(info.code, locale);
  const Icon = FAMILY_ICON[info.family];
  const when =
    firstAt && lastAt && firstAt !== lastAt
      ? t("help.errors.span", { first: formatDateTime(firstAt), last: formatDateTime(lastAt) })
      : lastAt
        ? formatDateTime(lastAt)
        : null;
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      returnFocus={returnFocus}
      size="sm"
      figure={<Mascot mood="read" live="once" className="size-14" />}
      title={
        <span className="flex items-start gap-2">
          <Icon className={cn("mt-1 size-4 shrink-0", color)} aria-hidden="true" />
          {text.title}
        </span>
      }
      bodyClassName="flex flex-col gap-4"
    >
      <Part title={t("help.errors.happened")}>{text.meaning}</Part>
      <Part title={t("help.errors.next")}>
        <span className="flex flex-col gap-1">
          <Retries next={next} />
          {t(NEXT[next].text)}
        </span>
      </Part>
      <Part title={t("help.errors.fix")}>
        <span className="flex flex-col items-start gap-2">
          {text.action}
          {info.fixIn && (
            <Button asChild variant="outline" size="sm">
              <Link to={ERROR_FIX_PATH[info.fixIn]} onClick={() => onOpenChange(false)}>
                {t(`help.errors.fixIn.${info.fixIn}`)}
              </Link>
            </Button>
          )}
        </span>
      </Part>
      {chains.length > 0 && <Part title={t("help.errors.where")}>{chains.map(chainShortName).join(", ")}</Part>}
      {(count > 1 || when) && (
        <Part title={t("help.errors.often")}>{[count > 1 ? t.plural("help.errors.times", count) : null, when].filter(Boolean).join(" · ")}</Part>
      )}
      <ExpandableDetails summary={t("help.errors.original")} className="border-t border-foreground/10 pt-3">
        <div className="flex flex-col gap-2 text-xs">
          {details.map((d) => (
            <p key={d} className="font-mono break-words text-muted-foreground">
              {d}
            </p>
          ))}
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1 font-mono text-muted-foreground">
              {t("help.errors.code", { code: info.code })}
              <CopyButton value={info.code} label={t("help.errors.copyCode")} />
            </span>
            <Link
              to={errorCodePath(info.code)}
              state={{ from: pathname + search + hash }}
              onClick={() => onOpenChange(false)}
              className="text-link underline-offset-4 outline-none hover:underline focus-visible:underline"
            >
              {t("help.errors.allCodes")}
            </Link>
          </span>
        </div>
      </ExpandableDetails>
    </Modal>
  );
}

/**
 * Repeated failures shown once each: icon, title, how many times and on which chains (docs/design/error-display.md, "Grouping").
 * At most `limit` groups, then "+N more".
 */
export function ErrorGroups({
  items,
  limit = 3,
  className,
}: {
  /** `over`: that attempt has ended; a group has stopped only when every attempt behind it has. */
  items: readonly (ErrorOccurrence<ChainKey> & { over?: boolean })[];
  limit?: number;
  className?: string;
}) {
  const t = useT();
  const groups = groupErrors(items);
  if (groups.length === 0) return null;
  const shown = groups.slice(0, limit);
  const rest = groups.length - shown.length;
  return (
    <ul className={cn("flex flex-col gap-1 text-sm", className)} data-testid="error-groups">
      {shown.map((g) => (
        <li key={g.code} className="min-w-0">
          <ErrorNotice
            code={g.code}
            details={g.details}
            count={g.count}
            chains={g.chains}
            firstAt={g.firstAt}
            lastAt={g.lastAt}
            over={items.every((i) => i.code !== g.code || i.over === true)}
          />
        </li>
      ))}
      {rest > 0 && <li className="text-xs text-muted-foreground">{t("help.errors.more", { n: rest })}</li>}
    </ul>
  );
}
