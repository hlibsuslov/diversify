import { useState, type FormEvent } from "react";
import { KeyRoundIcon, ShieldAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { CopyButton } from "@/components/common/copy-button";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { useCreateApiKey, useDeleteApiKey } from "@/hooks/use-api-keys";
import { MasterPasswordDialog } from "@/features/auth/master-password-dialog";
import { timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import type { ApiKey, ApiKeyCreated, ApiKeyScope } from "@/lib/types";
import { ApiKeysList } from "./api-keys-list";
import { keyRef, needsConfirmation } from "./integrations-model";
import { KeyBoundsDialog } from "./key-bounds-dialog";
import { KeyBoundsFields } from "./key-bounds-fields";
import { type BoundsErrors, changeOf, NO_BOUNDS_DRAFT } from "./key-bounds-model";
import { KeyLimits } from "./key-limits";
import { ScopeBadge, SCOPES } from "./scope-badge";
import { SettingsPanel, SettingsSection } from "./settings-section";

/** What a level may do, and (for Admin and Full) what it never may: said before the key exists. */
function ScopeRights({ scope }: { scope: ApiKeyScope }) {
  const t = useT();
  const s = SCOPES.find((x) => x.value === scope) ?? SCOPES[0]!;
  return (
    <span className="flex flex-col gap-1.5 text-sm">
      <span className="text-muted-foreground">{t(s.can)}</span>
      {s.never && (
        <span className="flex items-start gap-2 text-foreground/80">
          <ShieldAlertIcon className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
          <span>{t(s.never)}</span>
        </span>
      )}
    </span>
  );
}

/**
 * API keys for scripts and MCP clients. Full access is offered first: only the owner can create a key, and what it may send is bounded on
 * the server (ADR 0009). Apply model: a Read key is created at once; a key that can change things (Control,
 * Admin, Full) is created after a confirmation that lists what it may do. The secret is shown once in a dialog that only closes on
 * purpose, is never stored, and leaves memory when it closes; the list shows a masked key and a safe id. Revoking asks first
 * and names the key. A Full key also takes the master password: it can send money and outlives the session.
 */
export function ApiKeysCard() {
  const t = useT();
  const remove = useDeleteApiKey();
  const [name, setName] = useState("");
  const [scope, setScope] = useState<ApiKeyScope>("full");
  const create = useCreateApiKey({ silent: scope === "full" });
  // The level being confirmed: the form itself goes back to Full as soon as the key exists.
  const [confirming, setConfirming] = useState<ApiKeyScope | null>(null);
  const [created, setCreated] = useState<ApiKeyCreated | null>(null);
  const [bounds, setBounds] = useState(NO_BOUNDS_DRAFT);
  const [errors, setErrors] = useState<BoundsErrors>({});
  const [editing, setEditing] = useState<ApiKey | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const scopeLabel = (s: ApiKeyScope) => t(SCOPES.find((x) => x.value === s)?.label ?? "settings.keys.scopeRead");

  async function createKey(password?: string) {
    const key = await create.mutateAsync({ name: name.trim(), scope, bounds: changeOf(bounds).change, ...(password ? { password } : {}) });
    setCreated(key);
    setName("");
    setScope("full");
    setBounds(NO_BOUNDS_DRAFT);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const found = changeOf(bounds).errors;
    setErrors(found);
    if (!name.trim() || create.isPending || Object.keys(found).length > 0) return;
    if (needsConfirmation(scope)) setConfirming(scope);
    else void createKey().catch(() => undefined);
  }

  function closeSecret() {
    setCreated(null);
    create.reset();
  }

  return (
    <SettingsSection id="api-keys" icon={KeyRoundIcon} title={t("settings.keys.title")} description={t("settings.keys.desc")}>
      <SettingsPanel>
        <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
          <Field>
            <FieldLabel htmlFor="key-name">{t("settings.keys.name")}</FieldLabel>
            <Input
              id="key-name"
              size="xl"
              value={name}
              maxLength={64}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("settings.keys.namePlaceholder")}
              autoComplete="off"
              className="sm:max-w-md"
            />
            <FieldDescription>{t("settings.keys.nameHelp")}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel id="key-scope-label">{t("settings.keys.access")}</FieldLabel>
            <SegmentedControl
              aria-labelledby="key-scope-label"
              value={scope}
              onValueChange={(v) => setScope(v as ApiKeyScope)}
              width="full"
              className="sm:w-fit"
            >
              {SCOPES.map((s) => (
                <SegmentedControlItem key={s.value} value={s.value}>
                  <s.icon aria-hidden="true" className="max-sm:hidden" />
                  {t(s.label)}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
            <div aria-live="polite">
              <ScopeRights scope={scope} />
            </div>
          </Field>
          <ExpandableDetails summary={t("settings.keys.boundsOptional")}>
            <KeyBoundsFields id="new-key" scope={scope} value={bounds} errors={errors} onChange={(patch) => setBounds((b) => ({ ...b, ...patch }))} />
          </ExpandableDetails>
          <div className="flex justify-end">
            <Button type="submit" size="lg" loading={create.isPending && confirming === null} disabled={!name.trim()}>
              {t("settings.keys.create")}
            </Button>
          </div>
        </form>
      </SettingsPanel>

      <KeyLimits />

      <ApiKeysList onEdit={setEditing} onRevoke={setRevoking} />

      <KeyBoundsDialog apiKey={editing} onClose={() => setEditing(null)} />

      <MasterPasswordDialog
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
        onOpenChange={(open) => !open && setConfirming(null)}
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
          <DialogHeader>
            <DialogTitle>{t("settings.keys.copyTitle")}</DialogTitle>
            <DialogDescription>{t("settings.keys.copyDesc")}</DialogDescription>
          </DialogHeader>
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

      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={t("settings.keys.revokeTitle", { name: revoking?.name ?? "" })}
        description={t("settings.keys.revokeDesc")}
        confirmLabel={t("settings.keys.revokeConfirm")}
        variant="destructive"
        pending={remove.isPending}
        onConfirm={async () => {
          if (!revoking) return;
          await remove.mutateAsync(revoking.id);
          toast.success(t("settings.keys.revoked", { name: revoking.name }));
        }}
      >
        {revoking && (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-lg bg-muted/50 px-3 py-2.5 text-sm">
            <dt className="text-muted-foreground">{t("settings.keys.colAccess")}</dt>
            <dd>
              <ScopeBadge scope={revoking.scope} />
            </dd>
            <dt className="text-muted-foreground">{t("settings.keys.idLabel")}</dt>
            <dd className="font-mono">{keyRef(revoking)}</dd>
            <dt className="text-muted-foreground">{t("settings.keys.colLastUsed")}</dt>
            <dd>{revoking.lastUsedAt ? timeAgo(revoking.lastUsedAt) : t("settings.keys.neverUsed")}</dd>
          </dl>
        )}
      </ConfirmDialog>
    </SettingsSection>
  );
}
