import { KeyRoundIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ErrorState } from "@/components/common/states";
import { useApiKeys } from "@/hooks/use-api-keys";
import { formatDateTime, timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import type { ApiKey } from "@/lib/types";
import { cn } from "@/lib/utils";
import { keyRef } from "./integrations-model";
import { BoundsLine } from "./key-bounds-fields";
import { InternetBadge, ScopeBadge } from "./scope-badge";
import { isBounded } from "@diversify/shared";
import { SURFACE } from "./settings-section";

const HEAD = "h-10 text-xs font-medium text-muted-foreground";

/** The keys there are, masked, each with its access and what it is held to. */
export function ApiKeysList({ onEdit, onRevoke }: { onEdit: (k: ApiKey) => void; onRevoke: (k: ApiKey) => void }) {
  const t = useT();
  const keys = useApiKeys();
  return keys.isPending ? (
    <Skeleton className="h-28 w-full rounded-2xl" role="status" aria-label={t("settings.keys.loading")} />
  ) : keys.isError ? (
    <ErrorState error={keys.error} onRetry={() => void keys.refetch()} className="rounded-2xl" />
  ) : keys.data.length === 0 ? (
    <div className={cn(SURFACE, "flex items-center gap-3 px-5 py-4 text-sm text-muted-foreground")}>
      <KeyRoundIcon className="size-4 shrink-0" aria-hidden="true" />
      {t("settings.keys.none")}
    </div>
  ) : (
    <div className={cn(SURFACE, "@container/keys")}>
      <Table aria-label={t("settings.keys.listLabel")}>
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            <TableHead className={`${HEAD} pl-4 sm:pl-5`}>{t("settings.keys.colName")}</TableHead>
            <TableHead className={`${HEAD} hidden sm:table-cell`}>{t("settings.keys.colAccess")}</TableHead>
            <TableHead className={`${HEAD} hidden @min-[45rem]/keys:table-cell`}>{t("settings.keys.colOwn")}</TableHead>
            <TableHead className={`${HEAD} hidden @min-[45rem]/keys:table-cell`}>{t("settings.keys.colCreated")}</TableHead>
            <TableHead className={`${HEAD} hidden sm:table-cell`}>{t("settings.keys.colLastUsed")}</TableHead>
            <TableHead className={`${HEAD} w-24 pr-4 sm:pr-5`}>
              <span className="sr-only">{t("settings.keys.colActions")}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {keys.data.map((k) => (
            <TableRow key={k.id}>
              <TableCell className="max-w-0 min-w-32 py-3 md:min-w-44 pl-4 sm:pl-5">
                <span className="block whitespace-normal wrap-anywhere font-medium">{k.name}</span>
                <span className="block truncate font-mono text-xs text-muted-foreground">
                  acr_•••• <span className="font-sans">· {t("settings.keys.keyId", { id: keyRef(k) })}</span>
                </span>
                <span className="hidden text-xs whitespace-normal text-muted-foreground sm:block @min-[45rem]/keys:hidden">
                  {t("settings.keys.colCreated")} · {formatDateTime(k.createdAt)}
                </span>
                <span className="@min-[45rem]/keys:hidden">
                  <BoundsLine bounds={k.bounds} scope={k.scope} />
                </span>
                <span className="mt-1 flex flex-wrap gap-1 sm:hidden">
                  <ScopeBadge scope={k.scope} />
                  {k.remote && <InternetBadge />}
                </span>
                <span className="block text-xs whitespace-normal text-muted-foreground sm:hidden">
                  {t("settings.keys.colLastUsed")}: {k.lastUsedAt ? timeAgo(k.lastUsedAt) : t("settings.keys.neverUsed")}
                </span>
              </TableCell>
              <TableCell className="hidden py-3 sm:table-cell">
                <span className="flex min-w-13 flex-wrap gap-1">
                  <ScopeBadge scope={k.scope} compact />
                  {k.remote && <InternetBadge compact />}
                </span>
              </TableCell>
              <TableCell className="hidden min-w-36 max-w-44 py-3 @min-[45rem]/keys:table-cell">
                {isBounded(k.bounds) ? <BoundsLine bounds={k.bounds} scope={k.scope} /> : <span className="text-muted-foreground">—</span>}
              </TableCell>
              <TableCell className="hidden py-3 text-xs whitespace-normal text-muted-foreground tabular-nums @min-[45rem]/keys:table-cell">
                {formatDateTime(k.createdAt)}
              </TableCell>
              <TableCell className={cn("hidden py-3 whitespace-normal sm:table-cell", !k.lastUsedAt && "text-muted-foreground")}>
                {k.lastUsedAt ? timeAgo(k.lastUsedAt) : t("settings.keys.neverUsed")}
              </TableCell>
              <TableCell className="py-2 pr-3 text-right whitespace-nowrap sm:pr-4">
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-muted-foreground"
                  aria-label={t("settings.keys.boundsAria", { name: k.name })}
                  onClick={() => onEdit(k)}
                >
                  <PencilIcon />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-muted-foreground hover:text-destructive"
                  aria-label={t("settings.keys.revokeAria", { name: k.name })}
                  onClick={() => onRevoke(k)}
                >
                  <Trash2Icon />
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
