import { useState, type ComponentProps } from "react";
import { ClipboardIcon, EyeIcon, EyeOffIcon, XIcon, type LucideIcon } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { BARE } from "./bare-field";

/** Plain-http panels have no clipboard to read; there the keyboard or the phone's own menu pastes. */
const canPaste = () => typeof navigator !== "undefined" && window.isSecureContext && typeof navigator.clipboard?.readText === "function";

/** A button that stands inside a field. */
export const INSIDE =
  "flex h-7 items-center gap-1 rounded-lg px-2 text-xs font-medium outline-none hover:bg-background focus-visible:ring-2 focus-visible:ring-ring/60";

/** Paste, offered only where the browser lets the page read the clipboard. */
export function PasteButton({ onPaste, className }: { onPaste: (text: string) => void; className?: string }) {
  const t = useT();
  if (!canPaste()) return null;
  async function paste() {
    // Refused by the owner or the browser: the field is there for the keyboard.
    const text = await navigator.clipboard.readText().catch(() => null);
    if (text?.trim()) onPaste(text.trim());
  }
  return (
    <button type="button" className={cn(INSIDE, "text-link", className)} onClick={() => void paste()}>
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
  ...props
}: Omit<ComponentProps<"input">, "value" | "onChange" | "type"> & { icon: LucideIcon; value: string; onChange: (v: string) => void }) {
  const t = useT();
  const [reveal, setReveal] = useState(false);
  // An emptied field hides again: the next key is not shown because the last one was.
  if (reveal && !value) setReveal(false);
  return (
    <div className="relative">
      <Icon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <input
        type={reveal ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="new-password"
        spellCheck={false}
        autoCapitalize="off"
        data-1p-ignore
        data-lpignore="true"
        className={cn(BARE, "py-2.5 pr-32 pl-9 font-mono", className)}
        {...props}
      />
      <div className="absolute inset-y-0 right-1 flex items-center gap-0.5">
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
            <button type="button" className={cn(INSIDE, "text-link")} onClick={() => onChange("")}>
              <XIcon className="size-3.5" aria-hidden="true" />
              {t("common.code.clear")}
            </button>
          </>
        ) : (
          <PasteButton onPaste={onChange} />
        )}
      </div>
    </div>
  );
}
