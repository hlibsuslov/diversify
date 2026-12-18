import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { Spinner } from "@/components/ui/spinner";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** How long the owner holds before a real-money action goes ahead. */
export const HOLD_MS = 1500;
/** How long a first press arms the press-twice alternative. */
const ARM_MS = 4000;
/** The second press counts only after this pause, so a double click or a repeating key can't stand in for two presses. */
const SECOND_PRESS_MS = 500;

interface Props {
  /** "Hold to send". */
  label: string;
  /** While held: "Confirming…". */
  holdingLabel: string;
  /** After the hold, while the parent works on it: "Signing…", "Sending…". Shows a spinner and keeps the button shut. */
  busyLabel?: string | null;
  disabled?: boolean;
  destructive?: boolean;
  /** Called once per completed hold (or second press). The parent sets `busyLabel` while it acts on it. */
  onConfirm: () => void;
  /**
   * The facts being confirmed (amounts, recipient, fee). When it changes, a hold in progress is dropped and has to start over,
   * so the owner never confirms numbers they did not see.
   */
  resetKey: string;
  duration?: number;
  className?: string;
}

/**
 * The last word on moving real money: press and hold the button until it fills. Letting go early, moving focus away, hiding the
 * page or a change of the facts drops the hold. The keyboard holds Space or Enter; a single key press never confirms. For anyone
 * who can't hold, "Press twice instead" turns it into an ordinary button that confirms on a second press within a few seconds.
 */
export function HoldToConfirm({
  label,
  holdingLabel,
  busyLabel = null,
  disabled = false,
  destructive = false,
  onConfirm,
  resetKey,
  duration = HOLD_MS,
  className,
}: Props) {
  const t = useT();
  const hintId = useId();
  const fill = useRef<HTMLSpanElement>(null);
  const frame = useRef<number | null>(null);
  const started = useRef<number | null>(null);
  // When it last confirmed: a second confirmation in the same moment (a pointer and a key, a fast double press) is dropped here,
  // before the parent's own pending state has had a render to shut the button.
  const confirmedAt = useRef(0);
  const armTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [holding, setHolding] = useState(false);
  const [pressTwice, setPressTwice] = useState(false);
  const [armed, setArmed] = useState(false);
  const busy = busyLabel !== null;
  const shut = disabled || busy;
  // What the running frame checks before it confirms: the button as rendered now, not as it was when the hold began.
  const live = useRef({ shut, resetKey, busy, onConfirm });
  live.current = { shut, resetKey, busy, onConfirm };
  const startKey = useRef(resetKey);

  function paint(progress: number, animate: boolean) {
    const el = fill.current;
    if (!el) return;
    el.style.transition = animate ? "transform 200ms ease-out" : "none";
    el.style.transform = `scaleX(${progress})`;
  }

  function stop(complete: boolean) {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    started.current = null;
    setHolding(false);
    // A completed hold stays full while the parent acts; a dropped one drains back.
    paint(complete ? 1 : 0, !complete);
  }

  function start() {
    if (shut || pressTwice || started.current !== null) return;
    started.current = performance.now();
    startKey.current = resetKey;
    setHolding(true);
    const tick = (now: number) => {
      if (started.current === null) return;
      // Shut meanwhile (the fee is being checked again) or the facts changed in the last frame: the hold is void.
      if (live.current.shut || live.current.resetKey !== startKey.current) {
        stop(false);
        return;
      }
      const progress = Math.min(1, (now - started.current) / duration);
      paint(progress, false);
      if (progress < 1) {
        frame.current = requestAnimationFrame(tick);
        return;
      }
      stop(true);
      confirmOnce();
    };
    frame.current = requestAnimationFrame(tick);
  }

  function confirmOnce() {
    const now = performance.now();
    if (now - confirmedAt.current < duration) return;
    confirmedAt.current = now;
    live.current.onConfirm();
    // The parent may decline without acting (nothing left after the fee): then the full button empties again.
    setTimeout(() => {
      if (!live.current.busy) paint(0, true);
    }, 400);
  }

  const cancel = () => {
    if (started.current !== null) stop(false);
  };

  // A change of what is being confirmed, the page going to the background, or the window closing drops a hold in progress.
  // biome-ignore lint/correctness/useExhaustiveDependencies: resetKey is the trigger, not a value read inside.
  useEffect(() => {
    cancel();
    setArmed(false);
  }, [resetKey]);
  // Subscribed once: re-subscribing on every render would cancel the running frame with it.
  const latestCancel = useRef(cancel);
  latestCancel.current = cancel;
  useEffect(() => {
    const drop = () => latestCancel.current();
    const onHide = () => document.visibilityState === "hidden" && drop();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("blur", drop);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("blur", drop);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      clearTimeout(armTimer.current);
    };
  }, []);
  // Shut while held: drop the hold (a disabled button may never see the release).
  // biome-ignore lint/correctness/useExhaustiveDependencies: shut is the trigger; cancel reads refs only.
  useEffect(() => {
    if (shut) cancel();
  }, [shut]);
  // Once the parent is done (an error sends the owner back here), the button is empty again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: paint only writes to a ref; busy is the trigger.
  useEffect(() => {
    if (!busy) paint(0, true);
  }, [busy]);

  function onPointerDown(e: PointerEvent<HTMLButtonElement>) {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    start();
  }
  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key !== " " && e.key !== "Enter") return;
    // The button's own click on Enter/Space must never confirm: only the hold (or the second press below) does.
    e.preventDefault();
    if (!e.repeat) start();
  }
  function ignoreRepeat(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault();
  }
  function onKeyUp(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key === " " || e.key === "Enter") cancel();
  }
  const armedAt = useRef(0);
  function onPress(e: MouseEvent<HTMLButtonElement>) {
    // A double click, or Enter held down, is not two decisions.
    if (!pressTwice || shut || e.detail > 1) return;
    if (!armed) {
      armedAt.current = performance.now();
      setArmed(true);
      clearTimeout(armTimer.current);
      armTimer.current = setTimeout(() => setArmed(false), ARM_MS);
      return;
    }
    if (performance.now() - armedAt.current < SECOND_PRESS_MS) return;
    clearTimeout(armTimer.current);
    setArmed(false);
    confirmOnce();
  }

  const text = busy ? busyLabel : holding ? holdingLabel : pressTwice ? (armed ? t("hold.pressAgain") : t("hold.pressToSend")) : label;
  return (
    <div className={cn("flex flex-col items-center gap-2", className)}>
      <button
        type="button"
        data-slot="hold-to-confirm"
        disabled={shut}
        aria-describedby={hintId}
        aria-busy={busy || undefined}
        onPointerDown={pressTwice ? undefined : onPointerDown}
        onPointerUp={cancel}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onKeyDown={pressTwice ? ignoreRepeat : onKeyDown}
        onKeyUp={pressTwice ? undefined : onKeyUp}
        onBlur={cancel}
        onClick={onPress}
        onContextMenu={(e) => e.preventDefault()}
        className={cn(
          "relative isolate flex h-14 w-full touch-none items-center justify-center gap-2 overflow-hidden rounded-xl bg-primary px-4 text-[15px] leading-tight font-semibold sm:text-base text-primary-foreground shadow-xs outline-none transition-[background-color,box-shadow,transform] duration-150 select-none [-webkit-touch-callout:none] focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none",
          !busy && "disabled:opacity-50",
          holding && "motion-safe:scale-[0.99]",
          armed && "ring-3 ring-primary/30",
          destructive && "bg-destructive text-destructive-foreground",
        )}
      >
        <span
          ref={fill}
          aria-hidden="true"
          style={{ transform: "scaleX(0)" }}
          className="absolute inset-0 -z-10 origin-left bg-[oklch(0_0_0/0.22)] dark:bg-[oklch(1_0_0/0.18)]"
        />
        {busy && <Spinner className="size-4" />}
        <span aria-live="polite">{text}</span>
      </button>
      <p id={hintId} className="text-center text-xs text-muted-foreground">
        {pressTwice ? t("hold.pressHint") : t("hold.hint")}
        {!pressTwice && <span className="sr-only"> {t("hold.keyboard")}</span>}{" "}
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            cancel();
            setArmed(false);
            setPressTwice((v) => !v);
          }}
          className="rounded-sm font-medium text-link underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {pressTwice ? t("hold.useHold") : t("hold.usePress")}
        </button>
      </p>
    </div>
  );
}
