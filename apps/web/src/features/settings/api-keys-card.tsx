import { useState, type FormEvent } from "react";
import { KeyRoundIcon, ShieldAlertIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { McpSnippet } from "./mcp-snippet";
import { CopyButton } from "@/components/common/copy-button";
import { ErrorState } from "@/components/common/states";
import { useApiKeys, useCreateApiKey, useDeleteApiKey } from "@/hooks/use-api-keys";
import { formatDateTime, timeAgo } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useT } from "@/lib/i18n";
import type { ApiKey, ApiKeyCreated, ApiKeyScope } from "@/lib/types";
import { ScopeBadge, SCOPES } from "./scope-badge";
import { SettingsPanel, SettingsSection, SURFACE } from "./settings-section";

const HEAD = "h-10 text-xs font-medium text-muted-foreground";

export function ApiKeysCard() {
  const t = useT();
  const keys = useApiKeys();
  const create = useCreateApiKey();
  const remove = useDeleteApiKey();
  const [name, setName] = useState("");
  const [scope, setScope] = useState<ApiKeyScope>("read");
  const [created, setCreated] = useState<ApiKeyCreated | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const selected = SCOPES.find((s) => s.value === scope) ?? SCOPES[0]!;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    create.mutate(
      { name: name.trim(), scope },
      {
        onSuccess: (k) => {
          setCreated(k);
          setName("");
        },
      },
    );
  }

  return (
    <SettingsSection id="api-keys" icon={KeyRoundIcon} title={t("settings.keys.title")} description={t("settings.keys.desc")}>
      <SettingsPanel>
        <form onSubmit={submit} className="flex flex-col gap-5">
          <Field>
            <FieldLabel htmlFor="key-name">{t("settings.keys.name")}</FieldLabel>
            <Input
              id="key-name"
              value={name}
              maxLength={64}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("settings.keys.namePlaceholder")}
              autoComplete="off"
            />
          </Field>
          <Field>
            <FieldLabel id="key-scope-label">{t("settings.keys.access")}</FieldLabel>
            <ToggleGroup
              type="single"
              variant="outline"
              size="lg"
              value={scope}
              onValueChange={(v) => v && setScope(v as ApiKeyScope)}
              aria-labelledby="key-scope-label"
              className="w-full sm:max-w-md"
            >
              {SCOPES.map((s) => (
                <ToggleGroupItem key={s.value} value={s.value} className="flex-1 px-2 dark:data-[state=on]:text-foreground">
                  <s.icon data-icon="inline-start" aria-hidden="true" />
                  {t(s.label)}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <div className="flex flex-col gap-1.5 text-sm" aria-live="polite" aria-label={t("settings.keys.levels")}>
              <p className="text-muted-foreground">{t(selected.can)}</p>
              {selected.never && (
                <p className="flex items-start gap-2 text-foreground/80">
                  <ShieldAlertIcon className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
                  <span>{t(selected.never)}</span>
                </p>
              )}
            </div>
          </Field>
          <div className="flex justify-end">
            <Button type="submit" disabled={!name.trim() || create.isPending}>
              {create.isPending && <Spinner data-icon="inline-start" />}
              {t("settings.keys.create")}
            </Button>
          </div>
        </form>
      </SettingsPanel>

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
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableHead className={`${HEAD} pl-4 sm:pl-5`}>{t("settings.keys.colName")}</TableHead>
                <TableHead className={HEAD}>{t("settings.keys.colAccess")}</TableHead>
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
                    <span className="block truncate text-xs text-muted-foreground sm:hidden">
                      {t("settings.keys.colLastUsed")} {k.lastUsedAt ? timeAgo(k.lastUsedAt) : t("settings.keys.never").toLowerCase()}
                    </span>
                  </TableCell>
                  <TableCell className="py-3">
                    <ScopeBadge scope={k.scope} />
                  </TableCell>
                  <TableCell className="hidden py-3 whitespace-nowrap text-muted-foreground tabular-nums md:table-cell">
                    {formatDateTime(k.createdAt)}
                  </TableCell>
                  <TableCell className={cn("hidden py-3 whitespace-nowrap sm:table-cell", !k.lastUsedAt && "text-muted-foreground")}>
                    {k.lastUsedAt ? timeAgo(k.lastUsedAt) : t("settings.keys.never")}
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

      <Dialog open={created !== null} onOpenChange={(o) => !o && setCreated(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("settings.keys.copyTitle")}</DialogTitle>
            <DialogDescription>{t("settings.keys.copyDesc")}</DialogDescription>
          </DialogHeader>
          {created && (
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="key-secret">{created.name}</FieldLabel>
                <div className="flex items-center gap-1 rounded-md border bg-muted px-3 py-2">
                  <input
                    id="key-secret"
                    readOnly
                    value={created.secret}
                    onFocus={(e) => e.currentTarget.select()}
                    className="min-w-0 flex-1 bg-transparent font-mono text-xs outline-none"
                  />
                  <CopyButton value={created.secret} label={t("settings.keys.copyKey")} />
                </div>
                <FieldDescription>
                  {t("settings.keys.lostHint", { scope: t(SCOPES.find((s) => s.value === created.scope)?.label ?? "settings.keys.scopeRead") })}
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel>{t("settings.keys.addToClaude")}</FieldLabel>
                <McpSnippet apiKey={created.secret} />
              </Field>
            </FieldGroup>
          )}
          <DialogFooter>
            <Button onClick={() => setCreated(null)}>{t("settings.keys.copied")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={t("settings.keys.revokeTitle", { name: revoking?.name ?? "" })}
        description={t("settings.keys.revokeDesc")}
        confirmLabel={t("settings.keys.revokeConfirm")}
        destructive
        pending={remove.isPending}
        onConfirm={async () => {
          if (!revoking) return;
          await remove.mutateAsync(revoking.id);
          toast.success(t("settings.keys.revoked"));
        }}
      />
    </SettingsSection>
  );
}
