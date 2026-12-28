import { useRef, useState, type ComponentProps } from "react";
import { ClipboardIcon, EyeIcon, EyeOffIcon, XIcon, type LucideIcon } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { BARE } from "./bare-field";

/** Plain-http panels have no clipboard to read; there the keyboard or the phone's own menu pastes. */
const canPaste = () => typeof navigator !== "undefined" && window.isSecureContext && typeof navigator.clipboard?.readText === "function";

export const CONNECTION_FIELD =
  "flex gap-2 rounded-lg border border-input bg-muted/60 pr-1 pl-3 transition-colors focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20 has-aria-invalid:border-destructive dark:border-transparent dark:bg-field dark:focus-within:border-ring dark:has-aria-invalid:border-destructive";

/** A button that stands inside a field. */
export const INSIDE =
  "flex h-7 items-center gap-1 rounded-lg px-2 text-xs font-medium outline-none hover:bg-background focus-visible:ring-2 focus-visible:ring-ring/60";

/** Paste, offered only where the browser lets the page read the clipboard. */
export function PasteButton({ onPaste, onFailure, className }: { onPaste: (text: string) => void; onFailure?: () => void; className?: string }) {
  const t = useT();
  if (!canPaste()) return null;
  async function paste(button: HTMLButtonElement) {
    // Refused by the owner or the browser: the field is there for the keyboard.
    const text = await navigator.clipboard.readText().catch(() => null);
    if (!button.isConnected || button.closest('[data-state="closed"]')) return;
    if (text?.trim()) onPaste(text.trim());
    else onFailure?.();
  }
  return (
    <button type="button" className={cn(INSIDE, "text-link", className)} onClick={(e) => void paste(e.currentTarget)}>
      <ClipboardIcon className="size-3.5" aria-hidden="true" />
      {t("common.code.paste")}
    </button>
  );
}

/**
 * A key or token: nobody types one, so Paste stands in the field and turns into Clear. It is hidden like a password until
 * the eye is pressed, which shows only what is in the field now: a saved key never comes back from the server.
 */
export function SecretInput({
  icon: Icon,
  value,
  onChange,
  className,
  framed,
  ...props
}: Omit<ComponentProps<"input">, "value" | "onChange" | "type"> & { icon: LucideIcon; framed?: boolean; value: string; onChange: (v: string) => void }) {
  const t = useT();
  const field = useRef<HTMLInputElement>(null);
  const [pasteFailed, setPasteFailed] = useState(false);
  const [reveal, setReveal] = useState(false);
  // An emptied field hides again: the next key is not shown because the last one was.
  if (reveal && !value) setReveal(false);
  function update(next: string) {
    setPasteFailed(false);
    onChange(next);
  }
  return (
    <>
      <div className={cn("relative", framed && cn(CONNECTION_FIELD, "h-control-form items-center"))}>
        <Icon
          className={cn("pointer-events-none size-4 shrink-0 text-muted-foreground", !framed && "absolute top-1/2 left-3 -translate-y-1/2")}
          aria-hidden="true"
        />
        <input
          ref={field}
          type={reveal ? "text" : "password"}
          value={value}
          onChange={(e) => update(e.target.value)}
          autoComplete="new-password"
          spellCheck={false}
          autoCapitalize="off"
          data-1p-ignore
          data-lpignore="true"
          className={cn(
            BARE,
            "font-mono",
            framed
              ? "h-full flex-1 rounded-none bg-transparent px-0 placeholder:font-sans focus:bg-transparent dark:bg-transparent dark:focus:bg-transparent"
              : cn("py-2.5 pl-9", value ? "pr-32" : "pr-24"),
            className,
          )}
          {...props}
        />
        <div className={cn("flex items-center gap-0.5", framed ? "shrink-0 [&_button]:h-9" : "absolute inset-y-0 right-1")}>
          {value ? (
            <>
              <button
                type="button"
                className={cn(INSIDE, "text-muted-foreground")}
                aria-label={t(reveal ? "settings.connections.keyDialog.hide" : "settings.connections.keyDialog.show")}
                aria-pressed={reveal}
                onClick={() => setReveal((v) => !v)}
              >
                {reveal ? <EyeOffIcon className="size-4" aria-hidden="true" /> : <EyeIcon className="size-4" aria-hidden="true" />}
              </button>
              <button
                type="button"
                className={cn(INSIDE, framed ? "text-muted-foreground" : "text-link")}
                onClick={() => {
                  update("");
                  field.current?.focus();
                }}
              >
                <XIcon className="size-3.5" aria-hidden="true" />
                <span className={framed ? "sr-only" : undefined}>{t("common.code.clear")}</span>
              </button>
            </>
          ) : (
            <PasteButton
              className={framed ? "gap-1.5 text-sm" : undefined}
              onPaste={(text) => {
                update(text);
                field.current?.focus();
              }}
              onFailure={() => {
                setPasteFailed(true);
                field.current?.focus();
              }}
            />
          )}
        </div>
      </div>
      {pasteFailed && (
        <p role="alert" className="mt-1 text-xs text-destructive">
          {t("settings.connections.keyDialog.pasteFailed")}
        </p>
      )}
    </>
  );
}
