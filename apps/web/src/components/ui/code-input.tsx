import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type ComponentProps,
  type KeyboardEvent,
  type MouseEvent,
  type Ref,
} from "react";
import { type CodeFormat, codeLength, formatCode, isRefused, pastedCode, typedCode } from "@/lib/code-entry";
import { cn } from "@/lib/utils";

/** `checking`: the server is asked; `success`: it knows the code. The words for each are the caller's. */
export type CodeStatus = "idle" | "checking" | "error" | "success";

interface CodeInputProps extends Omit<ComponentProps<"input">, "value" | "onChange" | "ref" | "size" | "maxLength"> {
  format: CodeFormat;
  /** Its characters without separators, upper case. */
  value: string;
  onChange: (code: string) => void;
  /** The last character came in, or the whole code at once. Not after changing one character of a full code: there may be another to change. */
  onComplete?: (code: string) => void;
  /** A key or a paste that no such code can hold. */
  onRefuse?: () => void;
  status?: CodeStatus;
  ref?: Ref<HTMLInputElement>;
}

/** Where typing goes: one character of what is there, a longer selection, or the first empty cell. */
interface Range {
  from: number;
  to: number;
}

const CELL =
  "relative grid min-w-0 flex-1 place-items-center rounded-lg border font-mono font-medium text-foreground uppercase transition-[border-color,background-color,color] duration-200 sm:rounded-[0.625rem]";
const CELL_TONE: Record<CodeStatus, string> = {
  idle: "border-input bg-muted/40 data-filled:border-foreground/25 data-filled:bg-card dark:bg-input/20 dark:data-filled:bg-input/45",
  checking: "border-input bg-muted/40 dark:bg-input/20",
  error: "border-destructive/50 bg-danger-soft/60 text-destructive",
  success: "border-success/45 bg-success-soft/60 text-success",
};
/** Between two characters that come in together, ms. */
const STAGGER = 26;

/**
 * A code in cells, one for each character. One real field lies over them, so a paste, a phone's keyboard, a screen reader and "select
 * all" see an ordinary text field; the cells only draw it. A click or an arrow stands on a character and the next key replaces it.
 */
export function CodeInput({ format, value, onChange, onComplete, onRefuse, status = "idle", className, ref, ...props }: CodeInputProps) {
  const length = codeLength(format);
  const input = useRef<HTMLInputElement>(null);
  const row = useRef<HTMLDivElement>(null);
  /** Where the caret belongs once React has written the value: writing it moves the caret to the end. */
  const caret = useRef<number | null>(null);
  const [range, setRange] = useState<Range | null>(null);
  const [together, setTogether] = useState(false);
  useImperativeHandle(ref, () => input.current!, []);

  const select = (from: number, to = from) => {
    const el = input.current;
    if (!el) return;
    // Never between two characters: on the one that follows.
    const end = from === to && from < el.value.length ? from + 1 : to;
    if (el.selectionStart !== from || el.selectionEnd !== end) el.setSelectionRange(from, end);
    setRange((r) => (r?.from === from && r.to === end ? r : { from, to: end }));
  };

  useLayoutEffect(() => {
    if (caret.current === null) return;
    const at = caret.current;
    caret.current = null;
    if (document.activeElement === input.current) select(at);
  });

  // A refused code is typed again more often than mended: all of it is selected, and a click still picks one character. One that is being
  // mended keeps its place, and a short one goes on.
  useEffect(() => {
    const el = input.current;
    if (status !== "error" || !el || (document.activeElement !== el && document.activeElement !== document.body)) return;
    el.focus({ preventScroll: true });
    const at = el.selectionStart ?? 0;
    const from = el.value.length < length || at < length ? at : 0;
    const to = from === 0 ? el.value.length : Math.min(from + 1, el.value.length);
    el.setSelectionRange(from, to);
    setRange({ from, to });
  }, [status, length]);

  function refuse() {
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      row.current?.animate({ translate: ["0", "3px", "0"] }, { duration: 160, easing: "ease-out" });
    onRefuse?.();
  }

  /** `at`: where the caret goes on from. */
  function put(next: string, at: number, whole: boolean) {
    caret.current = Math.min(at, length);
    // Drawn again even when the code stays as it was: only then the caret is put back.
    setRange({ from: caret.current, to: caret.current });
    setTogether(next.length - value.length > 1 || whole);
    if (next !== value) onChange(next);
    if (next.length === length && (whole || value.length < length)) onComplete?.(next);
  }

  function change(e: ChangeEvent<HTMLInputElement>) {
    const { value: text, selectionStart } = e.target;
    const { inputType } = e.nativeEvent as InputEvent;
    // Filled in from outside (a password manager, a test): no key was pressed, so it is read like a paste.
    if (!inputType) {
      const code = pastedCode(text, format) ?? typedCode(text, format).slice(0, length);
      return put(code, code.length, code.length === length);
    }
    const next = typedCode(text, format).slice(0, length);
    if (isRefused(text, format)) {
      refuse();
      // A wrong key takes away nothing of what it was typed over.
      if (next.length < value.length) return put(value, range?.from ?? value.length, false);
    }
    const at = typedCode(text.slice(0, selectionStart ?? text.length), format).length;
    // Backspace inside the code goes on to the character before, as it does at its end.
    // Some keyboards put a copied code in as if it were typed.
    const atOnce = next.length === length && [...next].filter((c, i) => c !== value[i]).length > 1;
    put(next, inputType === "deleteContentBackward" && at < next.length ? Math.max(0, at - 1) : at, atOnce);
  }

  function paste(e: ClipboardEvent<HTMLInputElement>) {
    e.preventDefault();
    if (status === "checking") return;
    const code = pastedCode(e.clipboardData.getData("text"), format);
    if (!code) return refuse();
    const { selectionStart, selectionEnd } = e.currentTarget;
    const whole = code.length === length;
    const from = whole ? 0 : (selectionStart ?? value.length);
    const next = whole ? code : (value.slice(0, from) + code + value.slice(selectionEnd ?? from)).slice(0, length);
    put(next, from + code.length, whole);
  }

  /** What is copied is the code as it is printed. */
  function copy(e: ClipboardEvent<HTMLInputElement>) {
    const { selectionStart, selectionEnd } = e.currentTarget;
    if (selectionStart !== 0 || selectionEnd !== value.length || value.length < length) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", formatCode(value, format));
  }

  function keyDown(e: KeyboardEvent<HTMLInputElement>) {
    props.onKeyDown?.(e);
    if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || !range) return;
    const to = { ArrowLeft: range.from - 1, ArrowRight: range.from + 1, Home: 0, End: value.length }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    select(Math.max(0, Math.min(to, value.length)));
  }

  /** The field's own text is not where the cells are: the cell under the pointer decides. */
  function click(e: MouseEvent<HTMLInputElement>) {
    if (e.detail > 1) return select(0, value.length);
    const cells = [...(row.current?.querySelectorAll<HTMLElement>("[data-cell]") ?? [])];
    const hit = cells.findIndex((c) => e.clientX <= c.getBoundingClientRect().right + 3);
    select(Math.min(hit < 0 ? length : hit, value.length));
  }

  const quiet = status === "checking" || status === "success";
  const active = range && !quiet && !(status === "error" && range.to - range.from > 1) ? range : null;
  return (
    <div
      ref={row}
      data-slot="code-input"
      data-status={status}
      className={cn("relative h-13 w-full text-xl data-[status=error]:animate-code-shake", length > 8 && "text-lg sm:text-xl", className)}
    >
      <CodeCells format={format} value={value} status={status} active={active} together={together} />
      <input
        {...props}
        ref={input}
        type="text"
        inputMode="text"
        autoComplete="off"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
        value={value}
        readOnly={status === "checking"}
        aria-invalid={status === "error" || undefined}
        aria-busy={status === "checking" || undefined}
        onChange={change}
        onPaste={paste}
        onCopy={copy}
        onKeyDown={keyDown}
        onClick={click}
        onSelect={(e) => {
          if (caret.current === null) select(e.currentTarget.selectionStart ?? 0, e.currentTarget.selectionEnd ?? 0);
        }}
        onFocus={(e) => {
          props.onFocus?.(e);
          select(value.length === length ? 0 : value.length, value.length);
        }}
        onBlur={(e) => {
          props.onBlur?.(e);
          setRange(null);
        }}
        className="absolute inset-0 size-full cursor-text rounded-lg bg-transparent font-mono text-base text-transparent caret-transparent outline-none selection:bg-transparent selection:text-transparent read-only:cursor-default"
      />
    </div>
  );
}

interface CellsProps {
  format: CodeFormat;
  value: string;
  status: CodeStatus;
  active: Range | null;
  together: boolean;
}

function CodeCells({ format, value, status, active, together }: CellsProps) {
  const single = active && active.to - active.from <= 1 ? Math.min(active.from, codeLength(format) - 1) : null;
  const cells = useRef<HTMLSpanElement>(null);
  let at = 0;
  return (
    <span ref={cells} aria-hidden="true" className={cn("relative flex h-full items-stretch gap-1.5 sm:gap-2", codeLength(format) > 8 && "gap-1 sm:gap-1.5")}>
      {format.groups.map((n, g) => (
        <span key={g} className="contents">
          {g > 0 && <span className="h-0.5 w-1.5 shrink-0 self-center rounded-full bg-foreground/20 sm:w-2.5" />}
          {Array.from({ length: n }, () => at++).map((i) => {
            const letter = value[i];
            const inRange = active !== null && single === null && i >= active.from && i < active.to;
            return (
              <span
                key={i}
                data-cell={i}
                data-filled={letter ? "" : undefined}
                style={status === "success" ? { transitionDelay: `${i * STAGGER}ms` } : undefined}
                className={cn(CELL, CELL_TONE[status], inRange && "border-primary/40 bg-primary/12 dark:bg-primary/20")}
              >
                {letter && (
                  <span
                    // A replaced character comes in like a new one.
                    key={letter}
                    style={together ? { animationDelay: `${i * STAGGER}ms` } : undefined}
                    className="animate-code-in"
                  >
                    <span
                      className={cn("block", status === "checking" && "animate-code-wave")}
                      style={status === "checking" ? { animationDelay: `${150 + i * 70}ms` } : undefined}
                    >
                      {letter}
                    </span>
                  </span>
                )}
                {!letter && single === i && <span className="h-[1.15em] w-[1.5px] animate-caret-blink rounded-full bg-foreground" />}
              </span>
            );
          })}
        </span>
      ))}
      <ActiveFrame cells={cells} index={single} />
    </span>
  );
}

/** The frame of the cell being typed into: one frame that glides on, not a border switched on and off. */
function ActiveFrame({ cells, index }: { cells: { current: HTMLSpanElement | null }; index: number | null }) {
  const frame = useRef<HTMLSpanElement>(null);
  const shown = useRef(false);
  useLayoutEffect(() => {
    const row = cells.current;
    const el = frame.current;
    if (!row || !el) return;
    const place = () => {
      const cell = index === null ? null : row.querySelector<HTMLElement>(`[data-cell="${index}"]`);
      el.style.opacity = cell ? "1" : "0";
      if (cell) {
        // Appears in place, and only then glides.
        el.style.transitionProperty = shown.current ? "" : "opacity";
        el.style.translate = `${cell.offsetLeft}px 0`;
        el.style.width = `${cell.offsetWidth}px`;
      }
      shown.current = cell !== null;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(row);
    return () => observer.disconnect();
  }, [cells, index]);
  return (
    <span
      ref={frame}
      className="pointer-events-none absolute inset-y-0 left-0 rounded-lg border-[1.5px] border-foreground/70 opacity-0 transition-[translate,width,opacity] duration-150 ease-out sm:rounded-[0.625rem]"
    />
  );
}

/** A code to compare with the one on another screen, in the middle, in the same cells. Read out and copied as it is printed. */
export function CodeDisplay({ code, format, className }: { code: string; format: CodeFormat; className?: string }) {
  let at = 0;
  return (
    <span className={cn("flex h-11 w-full items-stretch justify-center gap-1 text-lg", className)}>
      <span className="sr-only">{formatCode(code, format)}</span>
      {format.groups.map((n, g) => (
        <span key={g} aria-hidden="true" className="contents">
          {g > 0 && <span className="mx-0.5 h-0.5 w-2 shrink-0 self-center rounded-full bg-foreground/20" />}
          {Array.from({ length: n }, () => at++).map((i) => (
            <span key={i} className="grid min-w-0 max-w-9 flex-1 place-items-center rounded-md bg-muted font-mono font-medium text-foreground select-none">
              {code[i]}
            </span>
          ))}
        </span>
      ))}
    </span>
  );
}
