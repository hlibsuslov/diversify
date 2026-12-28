import { useState } from "react";
import { ClipboardIcon, XIcon } from "lucide-react";
import { useSecretTyped } from "@/components/common/mascot-stage";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { BARE, BareField } from "./telegram-field";

/** Plain-http panels have no clipboard to read; there the keyboard or the phone's own menu pastes. */
const canPaste = () => typeof navigator !== "undefined" && window.isSecureContext && typeof navigator.clipboard?.readText === "function";

const INSIDE =
  "absolute inset-y-0 right-1 my-auto flex h-7 items-center gap-1 rounded-lg px-2 text-xs font-medium text-link outline-none hover:bg-background focus-visible:ring-2 focus-visible:ring-ring/60";

/** The bot's token: nobody types one, so Paste stands in the field and turns into Clear. */
export function TokenField({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string }) {
  const t = useT();
  const [focused, setFocused] = useState(false);
  useSecretTyped(focused || value !== "");
  async function paste() {
    // Refused by the owner or the browser: the field is there for the keyboard.
    const text = await navigator.clipboard.readText().catch(() => null);
    if (text) onChange(text.trim());
  }
  return (
    <BareField id="tg-token" label={t("settings.telegram.botToken")} note={t("settings.telegram.tokenHelp")} error={error}>
      <div className="relative">
        <input
          id="tg-token"
          type="password"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          autoComplete="new-password"
          spellCheck={false}
          data-1p-ignore
          data-lpignore="true"
          aria-invalid={Boolean(error)}
          placeholder="123456789:AA…"
          className={cn(BARE, "pr-24 font-mono")}
        />
        {value ? (
          <button type="button" className={INSIDE} onClick={() => onChange("")}>
            <XIcon className="size-3.5" aria-hidden="true" />
            {t("common.code.clear")}
          </button>
        ) : (
          canPaste() && (
            <button type="button" className={INSIDE} onClick={() => void paste()}>
              <ClipboardIcon className="size-3.5" aria-hidden="true" />
              {t("common.code.paste")}
            </button>
          )
        )}
      </div>
    </BareField>
  );
}

/**
 * Who may open the bind link: a username, without its "@", or the numeric id of an account that has none.
 * A username never starts with a digit, so the two can't be mistaken.
 */
export function OwnerField({
  id,
  label,
  value,
  onChange,
  note,
  error,
  autoFocus,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  note?: string;
  error?: string;
  autoFocus?: boolean;
}) {
  const t = useT();
  const [byId, setById] = useState(() => /^\d+$/.test(value));
  return (
    <BareField id={id} label={label} error={error} note={byId ? t("settings.telegram.idHelp") : note}>
      {/* What the value is, chosen where it is written: a username or, for an account without one, its id. */}
      <div className="flex items-center rounded-xl bg-muted/60 transition-colors focus-within:bg-muted has-aria-invalid:bg-destructive/10">
        <div className="m-1 flex shrink-0 gap-0.5">
          {[false, true].map((id) => (
            <button
              key={String(id)}
              type="button"
              aria-label={t(id ? "settings.telegram.useId" : "settings.telegram.useUsername")}
              aria-pressed={byId === id}
              className={cn(
                "h-7 min-w-8 rounded-lg px-1.5 text-xs font-medium text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
                byId === id && "bg-background text-foreground shadow-xs",
              )}
              onClick={() => {
                if (byId === id) return;
                setById(id);
                onChange("");
              }}
            >
              {id ? "ID" : "@"}
            </button>
          ))}
        </div>
        <input
          id={id}
          value={value}
          onChange={(e) => onChange(byId ? e.target.value.replace(/\D/g, "") : e.target.value.replace(/^@+/, ""))}
          inputMode={byId ? "numeric" : undefined}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="off"
          // biome-ignore lint/a11y/noAutofocus: the form is opened by a press that asks for this field.
          autoFocus={autoFocus}
          aria-invalid={Boolean(error)}
          placeholder={byId ? "123456789" : "username"}
          className="min-w-0 flex-1 bg-transparent py-2 pr-3 pl-1.5 text-base outline-none placeholder:text-muted-foreground md:text-sm"
        />
      </div>
    </BareField>
  );
}
