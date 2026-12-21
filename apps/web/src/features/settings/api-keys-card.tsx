import { useState, type FormEvent } from "react";
import { KeyRoundIcon, ShieldAlertIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { CopyButton } from "@/components/common/copy-button";
import { ErrorState } from "@/components/common/states";
import { useApiKeys, useCreateApiKey, useDeleteApiKey } from "@/hooks/use-api-keys";
import { MasterPasswordDialog } from "@/features/auth/master-password-dialog";
import { formatDateTime, timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import type { ApiKey, ApiKeyCreated, ApiKeyScope } from "@/lib/types";
import { cn } from "@/lib/utils";
import { keyRef, needsConfirmation } from "./integrations-model";
import { KeySendLimit } from "./key-send-limit";
import { ScopeBadge, SCOPES } from "./scope-badge";
import { SettingsPanel, SettingsSection, SURFACE } from "./settings-section";

const HEAD = "h-10 text-xs font-medium text-muted-foreground";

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
  const keys = useApiKeys();
  const remove = useDeleteApiKey();
  const [name, setName] = useState("");
  const [scope, setScope] = useState<ApiKeyScope>("full");
  const create = useCreateApiKey({ silent: scope === "full" });
  // The level being confirmed: the form itself goes back to Full as soon as the key exists.
  const [confirming, setConfirming] = useState<ApiKeyScope | null>(null);
  const [created, setCreated] = useState<ApiKeyCreated | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const scopeLabel = (s: ApiKeyScope) => t(SCOPES.find((x) => x.value === s)?.label ?? "settings.keys.scopeRead");

  async function createKey(password?: string) {
    const key = await create.mutateAsync({ name: name.trim(), scope, ...(password ? { password } : {}) });
    setCreated(key);
    setName("");
    setScope("full");
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || create.isPending) return;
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
              role="radiogroup"
              aria-labelledby="key-scope-label"
              value={scope}
              onValueChange={(v) => setScope(v as ApiKeyScope)}
              className="w-full max-sm:h-auto max-sm:flex-col sm:w-fit"
            >
              {SCOPES.map((s) => (
                <SegmentedControlItem key={s.value} value={s.value} className="max-sm:h-9 max-sm:flex-none max-sm:justify-start">
                  <s.icon aria-hidden="true" />
                  {t(s.label)}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
            <div aria-live="polite">
              <ScopeRights scope={scope} />
            </div>
          </Field>
          <div className="flex justify-end">
            <Button type="submit" size="lg" loading={create.isPending && confirming === null} disabled={!name.trim()}>
              {t("settings.keys.create")}
            </Button>
          </div>
        </form>
      </SettingsPanel>

      <KeySendLimit />

      {keys.isPending ? (
        <Skeleton className="h-28 w-full rounded-2xl" role="status" aria-label={t("settings.keys.loading")} />
      ) : keys.isError ? (
        <ErrorState error={keys.error} onRetry={() => void keys.refetch()} className="rounded-2xl" />
      ) : keys.data.length === 0 ? (
        <div className={cn(SURFACE, "flex items-center gap-3 px-5 py-4 text-sm text-muted-foreground")}>
          <KeyRoundIcon className="size-4 shrink-0" aria-hidden="true" />
          {t("settings.keys.none")}
        </div>
      ) : (
        <div className={SURFACE}>
          <Table aria-label={t("settings.keys.listLabel")}>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead className={`${HEAD} pl-4 sm:pl-5`}>{t("settings.keys.colName")}</TableHead>
                <TableHead className={`${HEAD} hidden sm:table-cell`}>{t("settings.keys.colAccess")}</TableHead>
                <TableHead className={`${HEAD} hidden md:table-cell`}>{t("settings.keys.colCreated")}</TableHead>
                <TableHead className={`${HEAD} hidden sm:table-cell`}>{t("settings.keys.colLastUsed")}</TableHead>
                <TableHead className={`${HEAD} w-12 pr-4 sm:pr-5`}>
                  <span className="sr-only">{t("settings.keys.colRevoke")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {keys.data.map((k) => (
                <TableRow key={k.id}>
                  <TableCell className="max-w-0 min-w-32 py-3 pl-4 sm:pl-5">
                    <span className="block truncate font-medium">{k.name}</span>
                    <span className="block truncate font-mono text-xs text-muted-foreground">
                      acr_•••• <span className="font-sans">· {t("settings.keys.keyId", { id: keyRef(k) })}</span>
                    </span>
                    <span className="mt-1 block sm:hidden">
                      <ScopeBadge scope={k.scope} />
                    </span>
                    <span className="block truncate text-xs text-muted-foreground sm:hidden">
                      {t("settings.keys.colLastUsed")}: {k.lastUsedAt ? timeAgo(k.lastUsedAt) : t("settings.keys.neverUsed")}
                    </span>
                  </TableCell>
                  <TableCell className="hidden py-3 sm:table-cell">
                    <ScopeBadge scope={k.scope} />
                  </TableCell>
                  <TableCell className="hidden py-3 whitespace-nowrap text-muted-foreground tabular-nums md:table-cell">
                    {formatDateTime(k.createdAt)}
                  </TableCell>
                  <TableCell className={cn("hidden py-3 whitespace-nowrap sm:table-cell", !k.lastUsedAt && "text-muted-foreground")}>
                    {k.lastUsedAt ? timeAgo(k.lastUsedAt) : t("settings.keys.neverUsed")}
                  </TableCell>
                  <TableCell className="py-2 pr-3 text-right sm:pr-4">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="text-muted-foreground hover:text-destructive"
                      aria-label={t("settings.keys.revokeAria", { name: k.name })}
                      onClick={() => setRevoking(k)}
                    >
                      <Trash2Icon />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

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
