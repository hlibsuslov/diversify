import { useState } from "react";
import { KeyRoundIcon, PlusIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useDeleteApiKey } from "@/hooks/use-api-keys";
import { timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import type { ApiKey } from "@/lib/types";
import { ApiKeysList } from "./api-keys-list";
import { keyRef } from "./integrations-model";
import { KeyBoundsDialog } from "./key-bounds-dialog";
import { NewKeyDialog } from "./new-key-dialog";
import { ScopeBadge } from "./scope-badge";
import { SettingsSection } from "./settings-section";

/**
 * API keys for scripts and MCP clients: the list first (masked, with each key's access, its bounds and whether it is for the
 * internet), a new one behind "New key" (new-key-dialog.tsx). Revoking asks first and names the key.
 */
export function ApiKeysCard() {
  const t = useT();
  const remove = useDeleteApiKey();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ApiKey | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);

  return (
    <SettingsSection
      id="api-keys"
      icon={KeyRoundIcon}
      title={t("settings.keys.title")}
      description={t("settings.keys.desc")}
      action={
        <Button size="lg" onClick={() => setCreating(true)}>
          <PlusIcon data-icon="inline-start" aria-hidden="true" />
          {t("settings.shell.newKey.button")}
        </Button>
      }
    >
      <ApiKeysList onEdit={setEditing} onRevoke={setRevoking} />

      <NewKeyDialog open={creating} onOpenChange={setCreating} />

      <KeyBoundsDialog apiKey={editing} onClose={() => setEditing(null)} />

      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(o) => !o && setRevoking(null)}
        figure="guest"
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
