import { useState, type FormEvent } from "react";
import type { KeyBoundsInput, Settings } from "@diversify/shared";
import { FlaskConicalIcon, OctagonXIcon } from "lucide-react";
import { flushSync } from "react-dom";
import { QUIET_FOOTER } from "@/components/common/window-form";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PasswordField } from "@/features/auth/password-field";
import { ApiError } from "@/lib/api";
import { formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import type { ApiKeyScope } from "@/lib/types";
import { cn } from "@/lib/utils";
import { BoundsBlock, toInvalidField, useBoundRows } from "./bounds-block";
import { KeyBoundsFields } from "./key-bounds-fields";
import { type BoundsDraft, type BoundsErrors, chosenBounds, missingFor, summaryOf } from "./key-bounds-model";
import { ScopeField } from "./scope-field";

/** What the owner lets an agent have. */
export interface Granted {
  name: string;
  scope: ApiKeyScope;
  bounds: KeyBoundsInput;
  /** null when this right doesn't take it. */
  password: string | null;
}

interface Props {
  /** Starts the ids of its fields. */
  id: string;
  start: { name: string; scope: ApiKeyScope; bounds: BoundsDraft };
  settings: Settings;
  /** A key for the internet: always the password, an end and limits of its own (ADR 0023). */
  remote?: boolean;
  error: Error | null;
  /** The caller's own words for the error, when it has better ones. */
  problem?: string | null;
  pending: boolean;
  action: string;
  onSubmit: (granted: Granted) => void;
  /** The password is typed again: the last refusal no longer stands. */
  onEdit: () => void;
  onClose: () => void;
}

/** What an agent may do and what holds it, then the owner's yes: the same whether a terminal asked or an app is invited. */
export function GrantForm({ id, start, settings, remote = false, error, problem: said = null, pending, action, onSubmit, onEdit, onClose }: Props) {
  const t = useT();
  const [name, setName] = useState(start.name);
  const [scope, setScope] = useState<ApiKeyScope>(start.scope);
  const [draft, setDraft] = useState(start.bounds);
  const [errors, setErrors] = useState<BoundsErrors>({});
  const [password, setPassword] = useState("");
  // What a tried yes lacked and the field must say: the name, or (when nothing before it lacks) the password.
  const [tried, setTried] = useState(false);
  const [needsPassword, setNeedsPassword] = useState(false);
  const asksPassword = remote || scope === "full";
  const unnamed = name.trim() === "";
  const rows = useBoundRows(summaryOf(draft, scope, remote));

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    const form = e.currentTarget;
    const { change, errors: wrongNow } = chosenBounds(draft, scope);
    const found = { ...(remote && missingFor(scope, change)), ...wrongNow };
    flushSync(() => {
      setErrors(found);
      setTried(true);
      setNeedsPassword(asksPassword && !unnamed && Object.keys(found).length === 0);
    });
    if (unnamed || Object.keys(found).length > 0) return toInvalidField(form);
    if (asksPassword && !password) return form.querySelector<HTMLElement>('input[name="password"]')?.focus();
    onSubmit({ name: name.trim(), scope, bounds: change, password: asksPassword ? password : null });
  }

  // Another level: the last attempt no longer stands, and what it lacked doesn't pull the focus off the switch.
  const choose = (next: ApiKeyScope) => {
    setScope(next);
    setTried(false);
    setNeedsPassword(false);
    if (error) onEdit();
  };
  const typed = (next: string) => {
    setPassword(next);
    if (error) onEdit();
  };
  const refused = wrongPassword(error, t);
  const missing = needsPassword && !password ? t("auth.vault.passwordNeeded") : null;
  const problem = error && !refused ? (said ?? serverText(error.message)) : null;

  return (
    <form onSubmit={submit} className="flex min-w-0 flex-col gap-4" noValidate>
      <ScopeField id={`${id}-scope`} scope={scope} onChange={choose} />
      <BoundsBlock
        title={t("settings.connect.limits")}
        aside={<span className={cn("max-w-[45%] truncate font-normal", unnamed && "text-destructive")}>{name.trim() || t("settings.keys.summary.unset")}</span>}
        rows={rows}
      >
        <div className="flex flex-col gap-4">
          <Field data-invalid={(tried && unnamed) || undefined} className="gap-1.5">
            <FieldLabel htmlFor={`${id}-name`}>{t("settings.keys.name")}</FieldLabel>
            <Input
              id={`${id}-name`}
              size="xl"
              value={name}
              maxLength={64}
              autoComplete="off"
              aria-invalid={tried && unnamed}
              onChange={(e) => setName(e.target.value)}
            />
            {tried && unnamed && <FieldError>{t("settings.keys.nameNeeded")}</FieldError>}
          </Field>
          <KeyBoundsFields
            id={`${id}-key`}
            reserve
            remote={remote}
            scope={scope}
            value={draft}
            errors={errors}
            onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
          />
          <p className="text-sm text-muted-foreground">
            {t("settings.connect.shared", { buy: formatUsd(settings.keyBuys.dailyUsd), send: formatUsd(settings.keySends.dailyUsd) })}
          </p>
        </div>
      </BoundsBlock>
      <PasswordSlot id={`${id}-password`} asks={asksPassword} value={password} problem={refused ?? missing} onChange={typed} />
      {problem && <FieldError role="alert">{problem}</FieldError>}
      {/* Stays in reach when the window is taller than the screen. */}
      <div className="sticky -bottom-4 z-10 -mx-4 -mb-4 flex flex-col gap-2 rounded-b-xl bg-popover px-4 pt-1 pb-4">
        <InTheWay settings={settings} trades={scope === "admin" || scope === "full"} />
        <DialogFooter className={QUIET_FOOTER}>
          <Button type="button" variant="ghost" size="xl" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" size="xl" loading={pending}>
            {action}
          </Button>
        </DialogFooter>
      </div>
    </form>
  );
}

function wrongPassword(error: Error | null, t: ReturnType<typeof useT>): string | null {
  const code = error instanceof ApiError ? error.code : null;
  if (code === "wrong_password") return t("auth.vault.wrongPassword");
  return code === "too_many_attempts" ? t("auth.vault.tooManyAttempts") : null;
}

/** The password's place, as tall with the field as without, so the level can be switched without the window moving. */
function PasswordSlot({ asks, ...field }: { asks: boolean; id: string; value: string; problem: string | null; onChange: (v: string) => void }) {
  const t = useT();
  return (
    <div className="grid *:col-start-1 *:row-start-1">
      <div aria-hidden="true" className="invisible flex flex-col gap-1.5">
        <span className="text-sm leading-snug">&nbsp;</span>
        <span className="h-control-form" />
        <span className="min-h-5" />
      </div>
      {asks ? <PasswordField {...field} /> : <p className="self-center text-center text-sm text-muted-foreground">{t("settings.connect.noPassword")}</p>}
    </div>
  );
}

/**
 * What the agent would run into after the approval, said above the yes. The vault is open whenever the panel is. A level that
 * can't trade keeps the place empty, so the window stays as it is.
 */
function InTheWay({ settings, trades }: { settings: Settings; trades: boolean }) {
  const t = useT();
  const stopped = settings.killSwitch;
  if (!stopped && settings.tradingMode !== "paper") return null;
  const Icon = stopped ? OctagonXIcon : FlaskConicalIcon;
  return (
    <p className={cn("flex min-w-0 items-start gap-2 text-[0.8125rem] leading-5", !trades && "invisible")}>
      <Icon aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", stopped ? "text-warning" : "text-info")} />
      {t(stopped ? "settings.connect.stopped" : "settings.connect.paper")}
    </p>
  );
}
