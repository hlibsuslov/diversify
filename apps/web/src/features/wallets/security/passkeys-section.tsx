import { useState, type FormEvent } from "react";
import { Notice } from "@/components/common/notice";
import { FingerprintIcon, KeyRoundIcon, PlusIcon, RotateCwIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { SettingsGroup } from "@/features/settings/settings-section";
import { formatDate } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { credentialTail, sharedNameIds } from "./passkey-model";
import { passkeysSupported, usePasskeys, useRegisterPasskey, useRemovePasskey, type Passkey } from "./passkeys";
import { SecurityRow } from "./security-row";

const validDate = (iso: string | null): iso is string => iso !== null && !Number.isNaN(Date.parse(iso));

/** Passkeys that unlock the vault on this host: the list, adding one and removing one after a confirmation that names it. */
export function PasskeysGroup({ unlocked }: { unlocked: boolean }) {
  const t = useT();
  const passkeys = usePasskeys();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const supported = passkeysSupported();
  const list = passkeys.data ?? [];
  const shared = sharedNameIds(list);

  return (
    <>
      <SettingsGroup list>
        <SecurityRow
          icon={FingerprintIcon}
          title={t("security.passkeys.title")}
          status={passkeys.data && <Badge variant="neutral">{t.plural("security.passkeys.count", list.length)}</Badge>}
          help={supported ? t("security.passkeys.desc") : t("security.passkeys.unsupported")}
        >
          <Button variant="outline" disabled={!supported || !unlocked} onClick={() => setAdding(true)}>
            <PlusIcon data-icon="inline-start" />
            {t("security.passkeys.add")}
          </Button>
        </SecurityRow>
        {passkeys.isPending ? (
          <li className="px-4 py-4 sm:px-5">
            <Skeleton className="h-10 w-full" role="status" aria-label={t("security.passkeys.loading")} />
          </li>
        ) : passkeys.isError ? (
          <li className="px-4 sm:px-5">
            <Notice
              role="alert"
              tone="danger"
              title={t("security.passkeys.loadFailed")}
              actions={
                <Button variant="ghost" loading={passkeys.isFetching} onClick={() => void passkeys.refetch()}>
                  <RotateCwIcon data-icon="inline-start" />
                  {t("common.tryAgain")}
                </Button>
              }
            />
          </li>
        ) : list.length === 0 ? (
          <li className="px-4 py-4 text-sm text-muted-foreground sm:px-5">{t("security.passkeys.empty")}</li>
        ) : (
          list.map((p) => <PasskeyRow key={p.id} passkey={p} showId={shared.has(p.id)} onRemove={() => setRemoving(p)} />)
        )}
      </SettingsGroup>
      <AddPasskeyDialog open={adding} onOpenChange={setAdding} />
      <RemovePasskeyDialog passkey={removing} others={list.length - 1} onClose={() => setRemoving(null)} />
    </>
  );
}

function PasskeyRow({ passkey, showId, onRemove }: { passkey: Passkey; showId: boolean; onRemove: () => void }) {
  const t = useT();
  const added = validDate(passkey.createdAt) ? t("security.passkeys.added", { date: formatDate(passkey.createdAt) }) : t("security.passkeys.addedUnknown");
  const used = validDate(passkey.lastUsedAt) ? t("security.passkeys.lastUsed", { date: formatDate(passkey.lastUsedAt) }) : t("security.passkeys.neverUsed");
  return (
    <SecurityRow
      icon={KeyRoundIcon}
      className="sm:pl-8"
      title={<span className="min-w-0 [overflow-wrap:anywhere]">{passkey.name}</span>}
      status={
        <>
          {showId && (
            <Badge variant="outline" className="font-mono" title={t("security.passkeys.idHint")}>
              {t("security.passkeys.id", { id: credentialTail(passkey.id) })}
            </Badge>
          )}
          {!passkey.usableHere && <Badge variant="neutral">{t("security.passkeys.otherHost", { host: passkey.rpId })}</Badge>}
        </>
      }
      help={
        <span>
          {added} · {used}
        </span>
      }
    >
      <Button variant="ghost" onClick={onRemove} aria-label={t("security.passkeys.remove", { name: passkey.name })}>
        <Trash2Icon data-icon="inline-start" />
        {t("security.passkeys.removeShort")}
      </Button>
    </SecurityRow>
  );
}

/** Names the key (and its date, for keys that share a name) and says what still unlocks the vault afterwards. */
function RemovePasskeyDialog({ passkey, others, onClose }: { passkey: Passkey | null; others: number; onClose: () => void }) {
  const t = useT();
  const remove = useRemovePasskey();
  return (
    <ConfirmDialog
      open={passkey !== null}
      onOpenChange={(o) => !o && onClose()}
      title={t("security.passkeys.removeTitle", { name: passkey?.name ?? "" })}
      description={
        passkey && (
          <>
            {t("security.passkeys.removeDesc", { date: validDate(passkey.createdAt) ? formatDate(passkey.createdAt) : t("security.passkeys.dateUnknown") })}{" "}
            {others > 0 ? t.plural("security.passkeys.removeLeft", others) : t("security.passkeys.removeLeftNone")}
          </>
        )
      }
      confirmLabel={t("security.passkeys.removeShort")}
      variant="destructive"
      pending={remove.isPending}
      onConfirm={async () => {
        if (!passkey) return;
        await remove.mutateAsync(passkey.id);
        toast.success(t("security.passkeys.removed"));
      }}
    />
  );
}

function AddPasskeyDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">{open && <AddForm onClose={() => onOpenChange(false)} />}</DialogContent>
    </Dialog>
  );
}

function AddForm({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const register = useRegisterPasskey();
  const valid = name.trim().length > 0 && password.length > 0;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    register.mutate(
      { name: name.trim(), password },
      {
        onSuccess: () => {
          toast.success(t("security.passkeys.addedToast"));
          onClose();
        },
      },
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("security.passkeys.addTitle")}</DialogTitle>
        <DialogDescription>{t("security.passkeys.addDesc")}</DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="passkey-name">{t("security.passkeys.name")}</FieldLabel>
            <Input
              id="passkey-name"
              size="xl"
              maxLength={64}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("security.passkeys.namePlaceholder")}
              aria-describedby="passkey-name-help"
              autoFocus
            />
            <FieldDescription id="passkey-name-help">{t("security.passkeys.nameHelp")}</FieldDescription>
          </Field>
          <Field data-invalid={register.isError || undefined}>
            <FieldLabel htmlFor="passkey-password">{t("auth.vault.masterPassword")}</FieldLabel>
            <Input
              id="passkey-password"
              size="xl"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={register.isError}
              aria-describedby="passkey-password-help"
            />
            {register.isError ? (
              <FieldError id="passkey-password-help">{register.error.message}</FieldError>
            ) : (
              <FieldDescription id="passkey-password-help">{t("security.passkeys.addHelp")}</FieldDescription>
            )}
          </Field>
        </FieldGroup>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!valid} loading={register.isPending}>
            <FingerprintIcon data-icon="inline-start" />
            {t("security.passkeys.addSubmit")}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
