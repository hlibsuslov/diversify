import { useState } from "react";
import type { Strategy } from "@diversify/shared";
import { ArchiveIcon, ChevronDownIcon, ChevronUpIcon, CopyIcon, Trash2Icon } from "lucide-react";
import { Collapsible } from "radix-ui";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Button } from "@/components/ui/button";
import { useErasesHistory } from "@/hooks/use-settings";
import { useArchivedStrategies, useDeleteStrategy } from "@/hooks/use-strategies";
import { formatDate } from "@/lib/format";
import { useT } from "@/lib/i18n";

/**
 * Closed strategies, out of the way: read-only, kept for their history (their buys stay in Activity, their books in
 * reconciliation) until the owner deletes them. Collapsed by default and absent when there are none.
 */
export function ArchivedStrategies({ walletLabel, onDuplicate }: { walletLabel: (id: string) => string; onDuplicate: (s: Strategy) => void }) {
  const t = useT();
  const archived = useArchivedStrategies();
  const remove = useDeleteStrategy();
  const erases = useErasesHistory();
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState<Strategy | null>(null);
  const list = archived.data ?? [];
  if (list.length === 0) return null;
  return (
    <Collapsible.Root open={open} onOpenChange={setOpen} className="flex flex-col gap-3">
      <Collapsible.Trigger asChild>
        <Button variant="ghost" className="-ml-2.5 self-start text-muted-foreground">
          <ArchiveIcon data-icon="inline-start" />
          {open ? t("strategies.archive.hide") : t("strategies.archive.show", { count: list.length })}
          {open ? <ChevronUpIcon data-icon="inline-end" /> : <ChevronDownIcon data-icon="inline-end" />}
        </Button>
      </Collapsible.Trigger>
      <Collapsible.Content>
        <ul className="divide-y rounded-xl border bg-muted/30" aria-label={t("strategies.archive.title")}>
          {list.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate font-medium">{s.name}</span>
              <span className="text-muted-foreground">
                {walletLabel(s.walletId)} · {t("strategies.archive.closedAt", { date: formatDate(s.closedAt) })}
              </span>
              <div className="flex items-center gap-1">
                <Button variant="ghost" size="sm" aria-label={t("common.duplicateNamed", { name: s.name })} onClick={() => onDuplicate(s)}>
                  <CopyIcon data-icon="inline-start" />
                  {t("common.duplicate")}
                </Button>
                <Button variant="ghost" size="sm" aria-label={t("common.deleteNamed", { name: s.name })} onClick={() => setDeleting(s)}>
                  <Trash2Icon data-icon="inline-start" />
                  {t("common.delete")}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </Collapsible.Content>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        figure="guest"
        title={t("strategies.list.deleteTitle", { name: deleting?.name ?? "" })}
        description={t(erases ? "common.historyErased" : "common.historyKept")}
        confirmLabel={t("strategies.list.deleteConfirm")}
        variant="destructive"
        pending={remove.isPending}
        onConfirm={async () => {
          if (!deleting) return;
          await remove.mutateAsync(deleting.id);
          toast.success(t("strategies.list.deleted"));
        }}
      />
    </Collapsible.Root>
  );
}
