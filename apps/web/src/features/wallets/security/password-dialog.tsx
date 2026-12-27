import { useState, type FormEvent } from "react";
import { TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { SecretHeader } from "@/components/common/secret-header";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { PasswordStrength } from "@/features/auth/password-strength";
import { useChangePassword } from "@/hooks/use-vault";
import { useT } from "@/lib/i18n";
import { usePasskeys } from "./passkeys";

const MIN = 12;

export function ChangePasswordDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">{open && <Form onClose={() => onOpenChange(false)} />}</DialogContent>
    </Dialog>
  );
}

function Form({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const change = useChangePassword();
  // Read before the change: the server drops every passkey with the old password, and the list is re-read afterwards.
  const passkeys = usePasskeys().data?.length ?? 0;
  const tooShort = next.length > 0 && next.length < MIN;
  const mismatch = confirm.length > 0 && confirm !== next;
  const valid = current.length > 0 && next.length >= MIN && next === confirm;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    change.mutate(
      { current, next },
      {
        onSuccess: () => {
          toast.success(t("wallets.security.password.changed"), {
            description: passkeys > 0 ? t.plural("wallets.security.password.passkeysRemoved", passkeys) : undefined,
          });
          onClose();
        },
      },
    );
  }

  return (
    <>
      <SecretHeader typed={current + next + confirm !== ""} error={change.error} title={t("wallets.security.password.title")}>
        {t("wallets.security.password.desc")}
      </SecretHeader>
      <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
        {passkeys > 0 && (
          <Alert variant="warning" icon={<TriangleAlertIcon />}>
            <AlertDescription>{t.plural("wallets.security.passwordRemovesPasskeys", passkeys)}</AlertDescription>
          </Alert>
        )}
        <FieldGroup>
          <Field data-invalid={change.isError || undefined}>
            <FieldLabel htmlFor="pw-current">{t("wallets.security.password.current")}</FieldLabel>
            <Input
              id="pw-current"
              size="xl"
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              aria-invalid={change.isError}
            />
            {change.isError && <FieldError>{change.error.message}</FieldError>}
          </Field>
          <Field data-invalid={tooShort || undefined}>
            <FieldLabel htmlFor="pw-next">{t("wallets.security.password.next")}</FieldLabel>
            <Input
              id="pw-next"
              size="xl"
              type="password"
              autoComplete="new-password"
              value={next}
              onChange={(e) => setNext(e.target.value)}
              aria-invalid={tooShort}
            />
            <PasswordStrength password={next} />
            {tooShort ? (
              <FieldError>{t("auth.password.tooShort", { min: MIN })}</FieldError>
            ) : (
              <FieldDescription>{t("wallets.security.password.nextHelp", { min: MIN })}</FieldDescription>
            )}
          </Field>
          <Field data-invalid={mismatch || undefined}>
            <FieldLabel htmlFor="pw-confirm">{t("wallets.security.password.confirm")}</FieldLabel>
            <Input
              id="pw-confirm"
              size="xl"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              aria-invalid={mismatch}
            />
            {mismatch && <FieldError>{t("auth.password.mismatch")}</FieldError>}
          </Field>
        </FieldGroup>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!valid} loading={change.isPending}>
            {t("wallets.security.password.submit")}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
