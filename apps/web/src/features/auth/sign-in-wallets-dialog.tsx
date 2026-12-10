import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useT } from "@/lib/i18n";
import { SignInWalletsPanel } from "./sign-in-wallets-panel";

/** Account menu modal: which wallets can sign in, add another, remove one. */
export function SignInWalletsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("auth.wallets.title")}</DialogTitle>
          <DialogDescription>{t("auth.wallets.desc")}</DialogDescription>
        </DialogHeader>
        {open && <SignInWalletsPanel />}
      </DialogContent>
    </Dialog>
  );
}
