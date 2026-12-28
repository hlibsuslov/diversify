import { useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { CopyButton } from "@/components/common/copy-button";
import { FigureHeader, SecretMade } from "@/components/common/secret-header";
import { QUIET_FOOTER, writingMood } from "@/components/common/window-form";
import { MasterPasswordDialog } from "@/features/auth/master-password-dialog";
import { useCreateApiKey } from "@/hooks/use-api-keys";
import { useT } from "@/lib/i18n";
import type { ApiKeyCreated, ApiKeyScope } from "@/lib/types";
import { BoundsBlock, toInvalidField, useBoundRows } from "./bounds-block";
import { needsConfirmation } from "./integrations-model";
import { KeyBoundsFields } from "./key-bounds-fields";
import { type BoundsErrors, chosenBounds, NO_BOUNDS_DRAFT, summaryOf } from "./key-bounds-model";
import { SCOPES } from "./scope-badge";
import { ScopeField, ScopeRights } from "./scope-field";

/**
 * A new API key, behind "New key". Full access is offered first: only the owner can create a key, and what it may send is
 * bounded on the server (ADR 0009). Apply model: a Read key is created at once; a key that can change things (Control, Admin,
 * Full) is created after a confirmation that lists what it may do, and a Full key also takes the master password: it can send
 * money and outlives the session. The secret is shown once in a dialog that only closes on purpose, is never stored, and
 * leaves memory when it closes.
 */
export function NewKeyDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  const [name, setName] = useState("");
  const [scope, setScope] = useState<ApiKeyScope>("full");
  const create = useCreateApiKey({ silent: scope === "full" });
  // The level being confirmed: the form itself goes back to Full as soon as the key exists.
  const [confirming, setConfirming] = useState<ApiKeyScope | null>(null);
  const [created, setCreated] = useState<ApiKeyCreated | null>(null);
  const [bounds, setBounds] = useState(NO_BOUNDS_DRAFT);
  const [errors, setErrors] = useState<BoundsErrors>({});
  const rows = useBoundRows(summaryOf(bounds, scope, false));
  const scopeLabel = (s: ApiKeyScope) => t(SCOPES.find((x) => x.value === s)?.label ?? "settings.keys.scopeRead");

  function reset() {
    setName("");
    setScope("full");
    setBounds(NO_BOUNDS_DRAFT);
    setErrors({});
  }

  async function createKey(password?: string) {
    const key = await create.mutateAsync({ name: name.trim(), scope, bounds: chosenBounds(bounds, scope).change, ...(password ? { password } : {}) });
    setCreated(key);
    reset();
    onOpenChange(false);
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const found = chosenBounds(bounds, scope).errors;
    const form = e.currentTarget;
    flushSync(() => setErrors(found));
    if (Object.keys(found).length > 0) toInvalidField(form);
    if (!name.trim() || create.isPending || Object.keys(found).length > 0) return;
    if (needsConfirmation(scope)) setConfirming(scope);
    else void createKey().catch(() => undefined);
  }

  function closeSecret() {
    setCreated(null);
    create.reset();
  }

  return (
    <>
      {/* One dialog at a time: the form steps aside for its confirmation and is back, as it was, when that is cancelled. */}
      <Dialog
        open={open && confirming === null}
        onOpenChange={(next) => {
          if (!next) reset();
          onOpenChange(next);
        }}
      >
        <DialogContent className="flex h-[min(40rem,90dvh)] max-h-[90dvh] flex-col overflow-y-auto sm:max-w-xl">
          <FigureHeader mood={writingMood(name)} title={t("settings.shell.newKey.title")}>
            {t("settings.shell.newKey.desc")}
          </FigureHeader>
          <form onSubmit={submit} className="flex min-h-0 min-w-0 flex-1 flex-col gap-3" noValidate>
            <div className="-mx-2 flex min-h-32 flex-1 flex-col gap-4 overflow-y-auto px-2 py-1 [scrollbar-gutter:stable]">
              <Field className="gap-1.5">
                <FieldLabel htmlFor="key-name">{t("settings.keys.name")}</FieldLabel>
                <Input
                  id="key-name"
                  size="xl"
                  value={name}
                  maxLength={64}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t("settings.keys.namePlaceholder")}
                  autoComplete="off"
                />
                <FieldDescription>{t("settings.keys.nameHelp")}</FieldDescription>
              </Field>
              <ScopeField id="key-scope" scope={scope} onChange={setScope} />
              <BoundsBlock title={t("settings.keys.boundsOptional")} rows={rows}>
                <KeyBoundsFields
                  id="new-key"
                  reserve
                  scope={scope}
                  value={bounds}
                  errors={errors}
                  onChange={(patch) => setBounds((b) => ({ ...b, ...patch }))}
                />
              </BoundsBlock>
            </div>
            <DialogFooter className={QUIET_FOOTER}>
              <Button type="button" variant="ghost" size="xl" onClick={() => onOpenChange(false)}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" size="xl" loading={create.isPending && confirming === null} disabled={!name.trim()}>
                {t("settings.keys.create")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <MasterPasswordDialog
        aboutMoney
        open={confirming === "full"}
        title={t("settings.keys.createConfirmTitle", { scope: scopeLabel("full") })}
        description={
          <span className="flex flex-col gap-3">
            {t("settings.keys.createConfirmDesc", { name: name.trim() })}
            <ScopeRights scope="full" />
          </span>
        }
        action={t("settings.keys.create")}
        onConfirm={createKey}
        onClose={() => setConfirming(null)}
      />

      <ConfirmDialog
        open={confirming !== null && confirming !== "full"}
        onOpenChange={(next) => !next && setConfirming(null)}
        title={t("settings.keys.createConfirmTitle", { scope: scopeLabel(scope) })}
        description={t("settings.keys.createConfirmDesc", { name: name.trim() })}
        confirmLabel={t("settings.keys.create")}
        variant="warning"
        pending={create.isPending}
        onConfirm={() => createKey()}
      >
        <ScopeRights scope={scope} />
      </ConfirmDialog>

      <Dialog open={created !== null} onOpenChange={(o) => !o && closeSecret()}>
        {/* Closes only on purpose (the button, the cross or Escape): a stray click outside would lose the only copy. */}
        <DialogContent className="sm:max-w-lg" onInteractOutside={(e) => e.preventDefault()}>
          <SecretMade title={t("settings.keys.copyTitle")}>{t("settings.keys.copyDesc")}</SecretMade>
          {created && (
            <Field>
              <FieldLabel htmlFor="key-secret">{created.name}</FieldLabel>
              <div className="flex items-center gap-1 rounded-md border bg-muted px-3 py-2">
                <input
                  id="key-secret"
                  readOnly
                  value={created.secret}
                  autoComplete="off"
                  spellCheck={false}
                  data-1p-ignore
                  data-lpignore="true"
                  onFocus={(e) => e.currentTarget.select()}
                  className="min-w-0 flex-1 bg-transparent font-mono text-sm outline-none"
                />
                <CopyButton value={created.secret} label={t("settings.keys.copyKey")} />
              </div>
              <FieldDescription>{t("settings.keys.lostHint", { scope: scopeLabel(created.scope) })}</FieldDescription>
            </Field>
          )}
          <DialogFooter>
            <Button size="lg" onClick={closeSecret}>
              {t("settings.keys.copied")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
