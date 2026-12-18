import { useMemo, useState } from "react";
import { BookUserIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import type { AddressBookEntry, ChainKey } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Address } from "@/components/common/address";
import { ChainLabel } from "@/components/common/chain-icon";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { DestinationAvatar } from "@/components/common/destination-avatar";
import { EmptyState, ErrorState } from "@/components/common/states";
import { PAGE } from "@/components/layout/frame";
import { PageHeader } from "@/components/layout/sub-nav";
import { useAddressBook, useDeleteAddress, useUpdateAddressIcon } from "@/hooks/use-address-book";
import { ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { formatDate } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { AddDestinationDialog } from "./add-destination-dialog";
import { DestinationIconEditor } from "./destination-icon-picker";

export default function DestinationsPage() {
  const t = useT();
  const book = useAddressBook();
  const remove = useDeleteAddress();
  const setIcon = useUpdateAddressIcon();
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<AddressBookEntry | null>(null);

  const groups = useMemo(() => {
    const map = new Map<ChainKey, AddressBookEntry[]>();
    for (const e of book.data ?? []) map.set(e.chain, [...(map.get(e.chain) ?? []), e]);
    return ORDERED_CHAIN_KEYS.filter((k) => map.has(k)).map((k) => [k, map.get(k)!] as const);
  }, [book.data]);

  return (
    <div className={PAGE.form}>
      <PageHeader
        title={t("wallets.destinations.title")}
        description={t("wallets.destinations.desc")}
        back={{ to: "/wallets", label: t("nav.wallets") }}
        action={
          // An empty book offers the same action in its empty state: one primary per screen.
          !(book.isSuccess && groups.length === 0) && (
            <Button size="lg" onClick={() => setAdding(true)}>
              {t("wallets.addDest.title")}
            </Button>
          )
        }
      />
      {book.isPending ? (
        <Skeleton className="h-40 w-full rounded-3xl" role="status" aria-label={t("wallets.destinations.loading")} />
      ) : book.isError ? (
        <ErrorState error={book.error} onRetry={() => void book.refetch()} />
      ) : groups.length === 0 ? (
        <EmptyState
          icon={BookUserIcon}
          title={t("wallets.destinations.emptyTitle")}
          description={t("wallets.destinations.emptyDesc")}
          action={<Button onClick={() => setAdding(true)}>{t("wallets.addDest.title")}</Button>}
        />
      ) : (
        <div className="flex flex-col gap-8">
          {groups.map(([chain, entries]) => (
            <section key={chain} aria-labelledby={`dest-${chain}`} className="flex flex-col gap-2">
              <h2 id={`dest-${chain}`} className="flex items-center gap-2 text-base font-semibold">
                <ChainLabel chain={chain} size={18} short />
                <span className="text-xs font-normal text-muted-foreground tabular-nums">{entries.length}</span>
              </h2>
              <ul className="divide-y divide-border/70 border-t border-border/70">
                {entries.map((e) => (
                  <li key={e.id} className="flex min-h-16 flex-wrap items-center gap-x-4 gap-y-1 py-3">
                    <span className="flex min-w-0 flex-1 basis-40 items-center gap-3">
                      <DestinationIconEditor
                        label={e.label}
                        icon={e.icon}
                        saveLabel={t("wallets.destIcon.save")}
                        onSave={async (icon) => {
                          await setIcon.mutateAsync({ id: e.id, icon });
                          toast.success(t("wallets.destIcon.saved"));
                        }}
                      >
                        <button
                          type="button"
                          aria-label={t("wallets.destIcon.change", { label: e.label })}
                          className="shrink-0 rounded-[28%] outline-none hover:opacity-85 focus-visible:ring-3 focus-visible:ring-ring/50"
                        >
                          <DestinationAvatar label={e.label} icon={e.icon} size="lg" />
                        </button>
                      </DestinationIconEditor>
                      <span className="truncate text-base font-medium">{e.label}</span>
                    </span>
                    <Address value={e.address} chain={e.chain} head={8} tail={6} />
                    <span className="hidden w-24 text-right text-xs text-muted-foreground tabular-nums sm:inline">{formatDate(e.createdAt)}</span>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="ms-auto"
                      aria-label={t("wallets.destinations.remove", { label: e.label })}
                      onClick={() => setDeleting(e)}
                    >
                      <Trash2Icon />
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      <AddDestinationDialog open={adding} onOpenChange={setAdding} />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t("wallets.destinations.removeTitle", { label: deleting?.label ?? "" })}
        description={t("wallets.destinations.removeDesc")}
        confirmLabel={t("wallets.destinations.removeConfirm")}
        variant="destructive"
        pending={remove.isPending}
        onConfirm={async () => {
          if (!deleting) return;
          await remove.mutateAsync(deleting.id);
          toast.success(t("wallets.destinations.removed"));
        }}
      />
    </div>
  );
}
