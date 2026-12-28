import { useState } from "react";
import { KeyRoundIcon } from "lucide-react";
import { useSecretTyped } from "@/components/common/mascot-stage";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { BareField } from "./bare-field";
import { SecretInput } from "./secret-input";

/** The bot's token. */
export function TokenField({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string }) {
  const t = useT();
  const [focused, setFocused] = useState(false);
  useSecretTyped(focused || value !== "");
  return (
    <BareField id="tg-token" label={t("settings.telegram.botToken")} note={t("settings.telegram.tokenHelp")} error={error}>
      <SecretInput
        id="tg-token"
        icon={KeyRoundIcon}
        value={value}
        onChange={onChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        aria-invalid={Boolean(error)}
        placeholder="123456789:AA…"
      />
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
      <div className="flex items-center rounded-xl bg-muted/60 transition-colors focus-within:bg-muted has-aria-invalid:bg-destructive/10 dark:bg-field dark:focus-within:bg-field dark:has-aria-invalid:bg-destructive/15">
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
