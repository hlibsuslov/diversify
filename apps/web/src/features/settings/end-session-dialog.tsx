import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { VaultUsername } from "@/features/auth/auth-layout";
import { useEndSessions } from "@/hooks/use-session";
import { ApiError } from "@/lib/api";
import { useT } from "@/lib/i18n";

/** `id` null: closed. Asks for the master password, which the server wants before a session newer than this one is ended. */
export function EndSessionDialog({ id, onClose }: { id: string | "others" | null; onClose: () => void }) {
  return (
    <Dialog open={id !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">{id !== null && <EndSessionForm id={id} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function EndSessionForm({ id, onClose }: { id: string | "others"; onClose: () => void }) {
  const t = useT();
  const [password, setPassword] = useState("");
  const end = useEndSessions({ silent: true });
  const code = end.error instanceof ApiError ? end.error.code : null;
  const problem =
    code === "wrong_password" ? t("auth.vault.wrongPassword") : code === "too_many_attempts" ? t("auth.vault.tooManyAttempts") : end.error?.message;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (password) end.mutate({ id, password }, { onSuccess: onClose });
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t(id === "others" ? "settings.account.signOutOthers" : "account.signOut")}</DialogTitle>
        <DialogDescription>{t("settings.account.newerSession")}</DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} className="flex flex-col gap-5" noValidate>
        <Field data-invalid={end.isError || undefined}>
          <VaultUsername />
          <FieldLabel htmlFor="end-session-password">{t("auth.vault.masterPassword")}</FieldLabel>
          <Input
            id="end-session-password"
            name="password"
            size="xl"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (end.isError) end.reset();
            }}
            aria-invalid={end.isError || undefined}
            aria-describedby="end-session-note"
          />
          <div id="end-session-note" aria-live="polite">
            {problem && <FieldError>{problem}</FieldError>}
          </div>
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" size="xl" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" size="xl" disabled={!password} loading={end.isPending}>
            {t("account.signOut")}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
