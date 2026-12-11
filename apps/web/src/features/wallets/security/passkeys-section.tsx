import { useState, type FormEvent } from "react";
import { FingerprintIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useT } from "@/lib/i18n";
import { passkeysSupported, usePasskeys, useRegisterPasskey, useRemovePasskey, type Passkey } from "./passkeys";

/** Passkeys that unlock the vault on this host. The password keeps working; a password change removes them all. */
export function PasskeysSection({ unlocked }: { unlocked: boolean }) {
  const t = useT();
  const passkeys = usePasskeys();
  const remove = useRemovePasskey();
  const [adding, setAdding] = useState(false);
  const supported = passkeysSupported();
  const list = passkeys.data ?? [];

  return (
    <section className="mt-6 overflow-hidden rounded-3xl bg-card ring-1 ring-foreground/10" aria-labelledby="passkeys-title">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-5 sm:px-7">
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
          <h2 id="passkeys-title" className="text-base font-medium">
            {t("security.passkeys.title")}
          </h2>
          <p className="text-sm text-muted-foreground">{supported ? t("security.passkeys.desc") : t("security.passkeys.unsupported")}</p>
        </div>
        <Button variant="outline" disabled={!supported || !unlocked} onClick={() => setAdding(true)}>
          <PlusIcon data-icon="inline-start" />
          {t("security.passkeys.add")}
        </Button>
      </div>
      {list.length > 0 && (
        <ul className="divide-y divide-border/70 border-t border-border/70">
          {list.map((p) => (
            <PasskeyRow
              key={p.id}
              passkey={p}
              removing={remove.isPending && remove.variables === p.id}
              onRemove={() => remove.mutate(p.id, { onSuccess: () => toast.success(t("security.passkeys.removed")) })}
            />
          ))}
        </ul>
      )}
      <AddPasskeyDialog open={adding} onOpenChange={setAdding} />
    </section>
  );
}

function PasskeyRow({ passkey, removing, onRemove }: { passkey: Passkey; removing: boolean; onRemove: () => void }) {
  const t = useT();
  const date = (iso: string) => new Date(iso).toLocaleDateString();
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 sm:px-7">
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <FingerprintIcon className="size-4 text-muted-foreground" aria-hidden />
          {passkey.name}
          {!passkey.usableHere && <Badge variant="neutral">{passkey.rpId}</Badge>}
        </p>
        <p className="text-xs text-muted-foreground">
          {t("security.passkeys.added", { date: date(passkey.createdAt) })}
          {passkey.lastUsedAt ? ` · ${t("security.passkeys.lastUsed", { date: date(passkey.lastUsedAt) })}` : ""}
        </p>
      </div>
      <Button variant="ghost" size="sm" disabled={removing} onClick={onRemove} aria-label={t("security.passkeys.remove", { name: passkey.name })}>
        {removing ? <Spinner data-icon="inline-start" /> : <Trash2Icon data-icon="inline-start" />}
        {t("security.passkeys.removeShort")}
      </Button>
    </li>
  );
}

function AddPasskeyDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">{open && <AddForm onClose={() => onOpenChange(false)} />}</DialogContent>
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
              maxLength={64}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("security.passkeys.namePlaceholder")}
              autoFocus
            />
          </Field>
          <Field data-invalid={register.isError || undefined}>
            <FieldLabel htmlFor="passkey-password">{t("auth.vault.masterPassword")}</FieldLabel>
            <Input
              id="passkey-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={register.isError}
            />
            {register.isError ? <FieldError>{register.error.message}</FieldError> : <FieldDescription>{t("security.passkeys.addHelp")}</FieldDescription>}
          </Field>
        </FieldGroup>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!valid || register.isPending}>
            {register.isPending ? <Spinner data-icon="inline-start" /> : <FingerprintIcon data-icon="inline-start" />}
            {t("security.passkeys.addSubmit")}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
