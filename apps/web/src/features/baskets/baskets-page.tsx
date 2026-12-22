import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { PlusIcon, ShoppingBasketIcon } from "lucide-react";
import { toast } from "sonner";
import { ChainKey, type Basket } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { PAGE } from "@/components/layout/frame";
import { PageHead, PageTitle } from "@/components/layout/sub-nav";
import { StrategiesNav } from "@/features/strategies/strategies-nav";
import { EmptyState, ErrorState } from "@/components/common/states";
import { useBaskets, useDeleteBasket } from "@/hooks/use-baskets";
import { useStrategies } from "@/hooks/use-strategies";
import { draftIds, useDraftScope } from "@/hooks/use-form-draft";
import { chainName, ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useT } from "@/lib/i18n";
import { copyName } from "@/lib/copy-name";
import { AssetFinderDialog } from "./asset-finder-dialog";
import { BasketCard } from "./basket-card";
import { BasketDialog, type BasketTarget } from "./basket-dialog";

// Dev only, while the owner picks a direction: ?design=a|b|c shows a prototype instead of the grid.
const DESIGNS = import.meta.env.DEV
  ? {
      a: lazy(() => import("./design/ledger").then((m) => ({ default: m.Ledger }))),
      b: lazy(() => import("./design/columns").then((m) => ({ default: m.Columns }))),
      c: lazy(() => import("./design/split").then((m) => ({ default: m.Split }))),
    }
  : null;
const DESIGN = DESIGNS?.[new URLSearchParams(window.location.search).get("design") as "a" | "b" | "c"];

const ANY = "any";
/** Group key for baskets without a sector; shown as a translated heading. */
const NO_SECTOR = "\u0000no-sector";

export default function BasketsPage() {
  const t = useT();
  const baskets = useBaskets();
  const strategies = useStrategies();
  const remove = useDeleteBasket();
  const [chain, setChain] = useState<ChainKey | undefined>();
  const [target, setTarget] = useState<BasketTarget | null>(null);
  const [deleting, setDeleting] = useState<Basket | null>(null);
  const [params, setParams] = useSearchParams();
  const scope = useDraftScope();
  const [drafts, setDrafts] = useState<ReadonlySet<string>>(() => new Set());
  // Read after the editor opens or closes (a closing editor writes its draft as it goes): that is when a draft appears or goes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `target` is the trigger, not an input
  useEffect(() => setDrafts(draftIds(scope, "basket")), [scope, target]);

  // Arriving from the token catalog: ?new=1&chain=..&token=.. opens the editor with that token.
  useEffect(() => {
    if (params.get("new") !== "1") return;
    const c = ChainKey.safeParse(params.get("chain"));
    const token = params.get("token");
    setTarget({ seed: { ...(c.success && { chain: c.data }), ...(token && { token }) } });
    setParams({}, { replace: true });
  }, [params, setParams]);

  // Arriving from a strategy's advice ("No market here: edit basket"): ?edit=<id> opens that basket's editor.
  useEffect(() => {
    const id = params.get("edit");
    if (!id || !baskets.data) return;
    const basket = baskets.data.find((b) => b.id === id);
    if (basket) setTarget({ basket });
    setParams({}, { replace: true });
  }, [params, setParams, baskets.data]);

  const usage = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of strategies.data ?? []) {
      const ids = s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds;
      for (const id of new Set(ids)) map.set(id, (map.get(id) ?? 0) + 1);
    }
    return map;
  }, [strategies.data]);

  const sectors = useMemo(() => [...new Set((baskets.data ?? []).map((b) => b.sector).filter(Boolean))].sort(), [baskets.data]);

  // One grid sorted by sector (no sector last), the sector as a small line above each name: a sector with a single basket
  // never leaves half a row empty.
  const shown = useMemo(
    () =>
      (baskets.data ?? [])
        .filter((b) => !chain || b.chain === chain)
        .map((b, i) => ({ basket: b, sector: b.sector || NO_SECTOR, i }))
        .sort((a, b) => (a.sector === b.sector ? a.i - b.i : a.sector === NO_SECTOR ? 1 : b.sector === NO_SECTOR ? -1 : a.sector.localeCompare(b.sector))),
    [baskets.data, chain],
  );

  const total = baskets.data?.length ?? 0;
  const duplicate = (of: Basket) => {
    const taken = (baskets.data ?? []).map((x) => x.name);
    setTarget({ copy: { of, name: copyName(of.name, taken, (n) => ` ${n === 1 ? t("common.copySuffix") : t("common.copySuffixN", { n })}`, 60) } });
  };

  return (
    <div className={PAGE.wide}>
      <PageTitle>{t("strategies.nav.baskets")}</PageTitle>
      <PageHead
        nav={<StrategiesNav />}
        actions={
          // An empty page offers the same action in its empty state: one primary per screen.
          <div className="flex flex-wrap gap-2">
            <AssetFinderDialog />
            {!(baskets.isSuccess && total === 0) && (
              <Button size="lg" onClick={() => setTarget({})}>
                <PlusIcon data-icon="inline-start" />
                {t("baskets.page.newBasket")}
              </Button>
            )}
          </div>
        }
      />
      {total > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Select value={chain ?? ANY} onValueChange={(v) => setChain(v === ANY ? undefined : (v as ChainKey))}>
            <SelectTrigger className="w-48" aria-label={t("baskets.page.chain")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={ANY}>{t("baskets.page.allChains")}</SelectItem>
                {ORDERED_CHAIN_KEYS.filter((k) => k !== "mock").map((k) => (
                  <SelectItem key={k} value={k}>
                    {chainName(k)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <p className="ml-auto text-xs text-muted-foreground tabular-nums" aria-live="polite">
            {t.plural("baskets.page.count", shown.length)}
          </p>
        </div>
      )}
      {baskets.isPending ? (
        <div className="grid gap-4 xl:grid-cols-2" role="status" aria-label={t("baskets.page.loading")}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-36" />
          ))}
        </div>
      ) : baskets.isError ? (
        <ErrorState error={baskets.error} onRetry={() => void baskets.refetch()} />
      ) : total === 0 ? (
        <EmptyState
          icon={ShoppingBasketIcon}
          title={t("baskets.page.emptyTitle")}
          description={t("baskets.page.emptyDesc")}
          action={
            <Button onClick={() => setTarget({})}>
              <PlusIcon data-icon="inline-start" />
              {t("baskets.page.newBasket")}
            </Button>
          }
        />
      ) : shown.length === 0 ? (
        <EmptyState
          icon={ShoppingBasketIcon}
          title={t("baskets.page.noneOnChain")}
          description={t("baskets.page.noneOnChainDesc")}
          action={
            <Button variant="outline" onClick={() => setChain(undefined)}>
              {t("baskets.page.showAll")}
            </Button>
          }
        />
      ) : DESIGN ? (
        <Suspense fallback={null}>
          <DESIGN baskets={shown.map((x) => x.basket)} onEdit={(basket) => setTarget({ basket })} onDelete={setDeleting} onDuplicate={duplicate} />
        </Suspense>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2 2xl:grid-cols-3">
          {shown.map(({ basket: b, sector }) => (
            <BasketCard
              key={b.id}
              basket={b}
              eyebrow={sector === NO_SECTOR ? t("baskets.page.noSector") : sector}
              usedBy={usage.get(b.id) ?? 0}
              draft={drafts.has(b.id)}
              onEdit={(basket) => setTarget({ basket })}
              onDelete={setDeleting}
              onDuplicate={duplicate}
            />
          ))}
        </div>
      )}
      <BasketDialog target={target} sectors={sectors} onClose={() => setTarget(null)} />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t("baskets.page.deleteTitle", { name: deleting?.name ?? "" })}
        description={(usage.get(deleting?.id ?? "") ?? 0) > 0 ? t("baskets.page.deleteUsed") : t("baskets.page.deleteUnused")}
        confirmLabel={t("baskets.page.deleteConfirm")}
        variant="destructive"
        pending={remove.isPending}
        onConfirm={async () => {
          if (!deleting) return;
          await remove.mutateAsync(deleting.id);
          toast.success(t("baskets.page.deleted"));
        }}
      />
    </div>
  );
}
