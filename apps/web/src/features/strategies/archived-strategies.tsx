import { useState } from "react";
import { ArchiveIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { Collapsible } from "radix-ui";
import { Button } from "@/components/ui/button";
import { useArchivedStrategies } from "@/hooks/use-strategies";
import { formatDate } from "@/lib/format";
import { useT } from "@/lib/i18n";

/**
 * Closed strategies, out of the way: read-only, kept for their history (their buys stay in Activity, their books in
 * reconciliation). Collapsed by default and absent when there are none.
 */
export function ArchivedStrategies({ walletLabel }: { walletLabel: (id: string) => string }) {
  const t = useT();
  const archived = useArchivedStrategies();
  const [open, setOpen] = useState(false);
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
            <li key={s.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm">
              <span className="min-w-0 truncate font-medium">{s.name}</span>
              <span className="text-muted-foreground">
                {walletLabel(s.walletId)} · {t("strategies.archive.closedAt", { date: formatDate(s.closedAt) })}
              </span>
            </li>
          ))}
        </ul>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
