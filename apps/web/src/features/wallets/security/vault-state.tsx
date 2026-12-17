import { LockKeyholeIcon, LockKeyholeOpenIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useT } from "@/lib/i18n";

/**
 * The vault's current mode, in words with a lock icon. Both states are neutral: "Unlocked" is how the bot can sign right
 * now, not a sign of strong protection, so it does not get the green that "Backed up" uses.
 */
export function VaultStateBadge({ unlocked }: { unlocked: boolean }) {
  const t = useT();
  const Icon = unlocked ? LockKeyholeOpenIcon : LockKeyholeIcon;
  return (
    <Badge variant="neutral" data-vault-state={unlocked ? "unlocked" : "locked"}>
      <Icon data-icon="inline-start" aria-hidden="true" />
      {unlocked ? t("wallets.security.unlocked") : t("wallets.security.locked")}
    </Badge>
  );
}
