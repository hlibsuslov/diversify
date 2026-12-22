import { useState, type FormEvent, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { VaultUsername } from "./auth-layout";

interface Props {
  title: string;
  description: ReactNode;
  /** The button that does it. */
  action: string;
  destructive?: boolean;
  /** Does it with the password; a refusal is shown on the field. */
  onConfirm: (password: string) => Promise<unknown>;
  onClose: () => void;
}

/** For what a session alone must not do: asks for the master password, which the server checks. */
export function MasterPasswordDialog({ open, ...props }: Props & { open: boolean }) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && props.onClose()}>
      <DialogContent className="sm:max-w-md">{open && <PasswordForm {...props} />}</DialogContent>
    </Dialog>
  );
}

function PasswordForm({ title, description, action, destructive = false, onConfirm, onClose }: Props) {
  const t = useT();
  const [password, setPassword] = useState("");
  // The variables hold the password: not kept once the dialog is closed.
  const confirm = useMutation({ meta: { silent: true }, gcTime: 0, mutationFn: onConfirm, onSuccess: onClose });
  const code = confirm.error instanceof ApiError ? confirm.error.code : null;
  const problem =
    code === "wrong_password" ? t("auth.vault.wrongPassword") : code === "too_many_attempts" ? t("auth.vault.tooManyAttempts") : confirm.error?.message;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (password && !confirm.isPending) confirm.mutate(password);
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
        <Field data-invalid={confirm.isError || undefined}>
          <VaultUsername />
          <FieldLabel htmlFor="confirm-master-password">{t("auth.vault.masterPassword")}</FieldLabel>
          <Input
            id="confirm-master-password"
            name="password"
            size="xl"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (confirm.isError) confirm.reset();
            }}
            aria-invalid={confirm.isError || undefined}
            aria-describedby="confirm-master-password-note"
          />
          <div id="confirm-master-password-note" aria-live="polite">
            {problem && <FieldError>{problem}</FieldError>}
          </div>
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" size="xl" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant={destructive ? "destructive" : "default"} size="xl" disabled={!password} loading={confirm.isPending}>
            {action}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
