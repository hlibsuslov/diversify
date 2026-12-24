import { useRef, useState, type ReactNode, type Ref } from "react";
import { CheckIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CodeInput, type CodeStatus } from "@/components/ui/code-input";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { type CodeFormat, codeLength, pastedCode, SETUP_CODE } from "@/lib/code-entry";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";

interface Props {
  id: string;
  format: CodeFormat;
  label: string;
  /** What stands above already names it. */
  hideLabel?: boolean;
  value: string;
  onChange: (code: string) => void;
  onComplete?: (code: string) => void;
  status?: CodeStatus;
  /** Why it was refused, with `status` "error". */
  problem?: string | null | undefined;
  /** What comes after the code, while there is nothing else to say. */
  next?: string | undefined;
  /** Whose code it is, with `status` "success". */
  found?: string | undefined;
  autoFocus?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  /** Beside the cells: the way on when the code doesn't go by itself. */
  children?: ReactNode;
  className?: string;
}

/** Plain-http panels have no clipboard to read; there the keyboard or the phone's own menu pastes. */
const canPaste = () => typeof navigator !== "undefined" && window.isSecureContext && typeof navigator.clipboard?.readText === "function";

/** A code with its name, one line for what comes next or is happening to it, and Paste, which becomes Clear. */
export function CodeField({
  id,
  format,
  label,
  hideLabel,
  value,
  onChange,
  onComplete,
  status = "idle",
  problem,
  next,
  found,
  autoFocus,
  inputRef,
  children,
  className,
}: Props) {
  const t = useT();
  const [hint, setHint] = useState<MessageKey | null>(null);
  const field = useRef<HTMLDivElement>(null);
  const focus = () => field.current?.querySelector("input")?.focus();

  function change(code: string) {
    setHint(null);
    onChange(code);
  }
  async function paste() {
    // Asked for and refused by the owner or the browser: the field is ready for the keyboard instead.
    const text = await navigator.clipboard.readText().catch(() => null);
    const code = text === null ? null : pastedCode(text, format);
    if (code) change(code);
    else if (text !== null) setHint("common.code.noPaste");
    focus();
    if (code?.length === codeLength(format)) onComplete?.(code);
  }

  const small = "-mr-2.5 text-muted-foreground pointer-coarse:-my-1 pointer-coarse:h-control-form";
  return (
    <Field ref={field} data-invalid={status === "error" || undefined} className={cn("gap-2.5", className)}>
      <FieldLabel htmlFor={id} className={cn(hideLabel && "sr-only")}>
        {label}
      </FieldLabel>
      {/* Eight cells stop growing at 27rem, a little taller than wide; the button stands beside them without squeezing them. */}
      <div
        className={cn(
          "grid gap-x-3 gap-y-2.5 sm:items-center",
          codeLength(format) <= 8 && "grid-cols-[minmax(0,27rem)] sm:grid-cols-[minmax(0,27rem)_auto] sm:justify-start",
        )}
      >
        <CodeInput
          id={id}
          format={format}
          value={value}
          onChange={change}
          onComplete={onComplete}
          onRefuse={() => setHint(format === SETUP_CODE ? "common.code.onlyHex" : "common.code.onlyLetters")}
          status={status}
          autoFocus={autoFocus}
          ref={inputRef}
          aria-describedby={`${id}-note`}
        />
        {children}
        <div className="flex min-h-control-dense items-start justify-between gap-3 text-sm text-muted-foreground sm:col-start-1">
          <div id={`${id}-note`} aria-live="polite" className="min-w-0 flex-1 self-center">
            <Note status={status} problem={problem} found={found} hint={hint ? t(hint) : next} />
          </div>
          {value ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={small}
              disabled={status === "checking"}
              onClick={() => {
                change("");
                focus();
              }}
            >
              {t("common.code.clear")}
            </Button>
          ) : (
            canPaste() && (
              <Button type="button" variant="ghost" size="sm" className={small} onClick={() => void paste()}>
                {t("common.code.paste")}
              </Button>
            )
          )}
        </div>
      </div>
    </Field>
  );
}

function Note({
  status,
  problem,
  found,
  hint,
}: {
  status: CodeStatus;
  problem?: string | null | undefined;
  found?: string | undefined;
  hint: string | undefined;
}): ReactNode {
  const t = useT();
  if (status === "error") return problem && <FieldError>{problem}</FieldError>;
  // Said only once it takes long enough to be read.
  if (status === "checking") return <span className="animate-in fade-in fill-mode-both delay-200">{t("common.code.checking")}</span>;
  if (status === "success" && found)
    return (
      <span className="flex animate-in items-center gap-2 text-success fade-in">
        <CheckIcon className="size-4 shrink-0 [&>path]:animate-check-draw" aria-hidden="true" />
        <span className="min-w-0 truncate">{found}</span>
      </span>
    );
  return (
    hint && (
      <span key={hint} className="animate-in fade-in">
        {hint}
      </span>
    )
  );
}
