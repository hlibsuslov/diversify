import { useState, type FormEvent, type ReactNode } from "react";
import { type KeyBoundsInput, NO_KEY_BOUNDS, type Settings, withBounds } from "@diversify/shared";
import { FlaskConicalIcon, OctagonXIcon } from "lucide-react";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { Notice } from "@/components/common/notice";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { VaultUsername } from "@/features/auth/auth-layout";
import { ApiError } from "@/lib/api";
import { formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import type { ApiKeyScope } from "@/lib/types";
import { BoundsLine, KeyBoundsFields } from "./key-bounds-fields";
import { type BoundsDraft, type BoundsErrors, chosenBounds, missingFor } from "./key-bounds-model";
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
  const { change } = chosenBounds(draft, scope);
  const trades = scope === "admin" || scope === "full";
  const asksPassword = remote || scope === "full";
  const ready = name.trim() !== "" && (!asksPassword || password !== "");

  function submit(e: FormEvent) {
    e.preventDefault();
    const found = { ...(remote && missingFor(scope, change)), ...chosenBounds(draft, scope).errors };
    setErrors(found);
    if (!ready || pending || Object.keys(found).length > 0) return;
    onSubmit({ name: name.trim(), scope, bounds: change, password: asksPassword ? password : null });
  }

  const typed = (next: string) => {
    setPassword(next);
    if (error) onEdit();
  };
  const wrong = wrongPassword(error, t);
  const problem = error && !wrong ? (said ?? serverText(error.message)) : null;

  return (
    <form onSubmit={submit} className="flex min-w-0 flex-col gap-5" noValidate>
      <ScopeField id={`${id}-scope`} scope={scope} onChange={setScope} />
      <div className="flex flex-col gap-1.5">
        <ExpandableDetails summary={t("settings.connect.limits")} defaultOpen={Object.keys(errors).length > 0}>
          <div className="flex flex-col gap-5">
            <Field>
              <FieldLabel htmlFor={`${id}-name`}>{t("settings.keys.name")}</FieldLabel>
              <Input id={`${id}-name`} size="lg" value={name} maxLength={64} autoComplete="off" onChange={(e) => setName(e.target.value)} />
            </Field>
            <KeyBoundsFields id={`${id}-key`} scope={scope} value={draft} errors={errors} onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))} />
            {trades && (
              <p className="text-sm text-muted-foreground">
                {t("settings.connect.shared", { buy: formatUsd(settings.keyBuys.dailyUsd), send: formatUsd(settings.keySends.dailyUsd) })}
              </p>
            )}
          </div>
        </ExpandableDetails>
        <BoundsLine bounds={withBounds(NO_KEY_BOUNDS, change)} scope={scope} />
      </div>
      <InTheWay settings={settings} trades={trades} />
      {asksPassword && <PasswordField id={`${id}-password`} value={password} wrong={wrong} onChange={typed} />}
      {problem && <FieldError role="alert">{problem}</FieldError>}
      <DialogFooter>
        <Button type="button" variant="outline" size="xl" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" size="xl" disabled={!ready} loading={pending}>
          {action}
        </Button>
      </DialogFooter>
    </form>
  );
}

function wrongPassword(error: Error | null, t: ReturnType<typeof useT>): string | null {
  const code = error instanceof ApiError ? error.code : null;
  if (code === "wrong_password") return t("auth.vault.wrongPassword");
  return code === "too_many_attempts" ? t("auth.vault.tooManyAttempts") : null;
}

function PasswordField({ id, value, wrong, onChange }: { id: string; value: string; wrong: string | null; onChange: (v: string) => void }) {
  const t = useT();
  return (
    <Field data-invalid={wrong !== null || undefined}>
      <VaultUsername />
      <FieldLabel htmlFor={id}>{t("auth.vault.masterPassword")}</FieldLabel>
      <Input
        id={id}
        name="password"
        size="xl"
        type="password"
        autoComplete="current-password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={wrong !== null || undefined}
        aria-describedby={`${id}-note`}
      />
      <div id={`${id}-note`} aria-live="polite">
        {wrong && <FieldError>{wrong}</FieldError>}
      </div>
    </Field>
  );
}

/** What the agent would run into after the approval, said before it. The vault is open whenever the panel is. */
function InTheWay({ settings, trades }: { settings: Settings; trades: boolean }): ReactNode {
  const t = useT();
  if (!trades) return null;
  if (settings.killSwitch) return <Notice tone="warning" icon={OctagonXIcon} title={t("settings.connect.stopped")} />;
  return settings.tradingMode === "paper" ? <Notice icon={FlaskConicalIcon} title={t("settings.connect.paper")} /> : null;
}
