import { useState, type FormEvent } from "react";
import { widensBounds, withBounds } from "@diversify/shared";
import { toast } from "sonner";
import { QUIET_FOOTER } from "@/components/common/window-form";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MasterPasswordDialog } from "@/features/auth/master-password-dialog";
import { useSetKeyBounds } from "@/hooks/use-api-keys";
import { useT } from "@/lib/i18n";
import type { ApiKey } from "@/lib/types";
import { KeyBoundsFields } from "./key-bounds-fields";
import { type BoundsErrors, changeOf, draftOf, missingFor } from "./key-bounds-model";

/** Changes what one key is held to. Giving a Full key, or one for the internet, more takes the master password, as creating one does. */
export function KeyBoundsDialog({ apiKey, onClose }: { apiKey: ApiKey | null; onClose: () => void }) {
  return (
    <Dialog open={apiKey !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex h-[min(40rem,90dvh)] max-h-[90dvh] flex-col overflow-y-auto sm:max-w-xl">
        {apiKey && <BoundsForm key={apiKey.id} apiKey={apiKey} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function BoundsForm({ apiKey, onClose }: { apiKey: ApiKey; onClose: () => void }) {
  const t = useT();
  const [draft, setDraft] = useState(() => draftOf(apiKey.bounds));
  const [errors, setErrors] = useState<BoundsErrors>({});
  const [confirming, setConfirming] = useState(false);
  const { change } = changeOf(draft, apiKey.bounds);
  const asksPassword = (apiKey.scope === "full" || apiKey.remote) && widensBounds(apiKey.bounds, withBounds(apiKey.bounds, change));
  const mutation = useSetKeyBounds({ silent: asksPassword });

  async function send(password?: string) {
    await mutation.mutateAsync({ id: apiKey.id, bounds: change, ...(password ? { password } : {}) });
    toast.success(t("settings.keys.boundsSaved"));
    onClose();
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const found = { ...(apiKey.remote && missingFor(apiKey.scope, change, apiKey.bounds)), ...changeOf(draft, apiKey.bounds).errors };
    setErrors(found);
    if (Object.keys(found).length > 0 || mutation.isPending) return;
    if (Object.keys(change).length === 0) return onClose();
    if (asksPassword) setConfirming(true);
    else void send().catch(() => undefined);
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("settings.keys.boundsTitle", { name: apiKey.name })}</DialogTitle>
        <DialogDescription>{t("settings.keys.boundsDesc")}</DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} className="flex min-h-0 min-w-0 flex-1 flex-col gap-3" noValidate>
        <div className="-mx-2 flex min-h-32 flex-1 flex-col gap-4 overflow-y-auto px-2 py-1 [scrollbar-gutter:stable]">
          <KeyBoundsFields
            id="edit-key"
            remote={apiKey.remote}
            scope={apiKey.scope}
            value={draft}
            errors={errors}
            onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
          />
        </div>
        <DialogFooter className={QUIET_FOOTER}>
          <Button type="button" variant="ghost" size="xl" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" size="xl" loading={mutation.isPending && !confirming}>
            {t("settings.form.save")}
          </Button>
        </DialogFooter>
      </form>
      <MasterPasswordDialog
        aboutMoney
        open={confirming}
        title={t("settings.keys.widenTitle", { name: apiKey.name })}
        description={t("settings.keys.widenDesc")}
        action={t("settings.form.save")}
        onConfirm={send}
        onClose={() => setConfirming(false)}
      />
    </>
  );
}
