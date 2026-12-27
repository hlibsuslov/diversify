import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { PlusIcon } from "lucide-react";
import { toast } from "sonner";
import { ChainKey, type Basket } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { play } from "@/components/common/mascot-stage";
import { PAGE } from "@/components/layout/frame";
import { PageTitle } from "@/components/layout/sub-nav";
import { SectionAction } from "@/features/strategies/strategies-section";
import { PrimaryAction } from "@/components/common/primary-action";
import { EmptyPage, EmptyState, ErrorPage } from "@/components/common/states";
import { useBaskets, useDeleteBasket } from "@/hooks/use-baskets";
import { useErasesHistory } from "@/hooks/use-settings";
import { useStrategies } from "@/hooks/use-strategies";
import { draftIds, useDraftScope } from "@/hooks/use-form-draft";
import { chainName, ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useT } from "@/lib/i18n";
import { copyName } from "@/lib/copy-name";
import { AssetFinderDialog } from "./asset-finder-dialog";
import { buyColumnShown } from "./basket-facts";
import { BasketTable } from "./basket-table";
import { BasketDialog, type BasketTarget } from "./basket-dialog";
import { usesBasket } from "./basket-liquidity";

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
  const erases = useErasesHistory();
  const users = (strategies.data ?? []).filter((x) => deleting && usesBasket(x, deleting.id));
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

  const sectors = useMemo(() => [...new Set((baskets.data ?? []).map((b) => b.sector).filter(Boolean))].sort(), [baskets.data]);

  // Sorted by sector (no sector last); each row names its own.
  const shown = useMemo(
    () =>
      (baskets.data ?? [])
        .filter((b) => !chain || b.chain === chain)
        .map((b, i) => ({ basket: b, sector: b.sector || NO_SECTOR, i }))
        .sort((a, b) => (a.sector === b.sector ? a.i - b.i : a.sector === NO_SECTOR ? 1 : b.sector === NO_SECTOR ? -1 : a.sector.localeCompare(b.sector))),
    [baskets.data, chain],
  );

  const total = baskets.data?.length ?? 0;
  const showChain = (next: ChainKey | undefined) => {
    setChain(next);
    play("look");
  };
  const duplicate = (of: Basket) => {
    const taken = (baskets.data ?? []).map((x) => x.name);
    setTarget({ copy: { of, name: copyName(of.name, taken, (n) => ` ${n === 1 ? t("common.copySuffix") : t("common.copySuffixN", { n })}`, 60) } });
  };

  return (
    <div className={PAGE.wide}>
      <PageTitle>{t("strategies.nav.baskets")}</PageTitle>
      {/* An empty page offers the same action in its empty state: one primary per screen. */}
      {!(baskets.isSuccess && total === 0) && (
        <SectionAction>
          <PrimaryAction onClick={() => setTarget({})}>{t("baskets.page.newBasket")}</PrimaryAction>
        </SectionAction>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0">
        {total > 0 && (
          <Select value={chain ?? ANY} onValueChange={(v) => showChain(v === ANY ? undefined : (v as ChainKey))}>
            <SelectTrigger size="lg" className="sm:w-48" aria-label={t("baskets.page.chain")}>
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
        )}
        <AssetFinderDialog />
        {total > 0 && (
          <p className="ml-auto text-xs text-muted-foreground tabular-nums" aria-live="polite">
            {t.plural("baskets.page.count", shown.length)}
          </p>
        )}
      </div>
      {baskets.isPending ? (
        <div className="flex flex-col gap-2" role="status" aria-label={t("baskets.page.loading")}>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
      ) : baskets.isError ? (
        <ErrorPage error={baskets.error} onRetry={() => void baskets.refetch()} />
      ) : total === 0 ? (
        <EmptyPage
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
          title={t("baskets.page.noneOnChain")}
          description={t("baskets.page.noneOnChainDesc")}
          action={
            <Button variant="outline" onClick={() => showChain(undefined)}>
              {t("baskets.page.showAll")}
            </Button>
          }
        />
      ) : (
        <BasketTable
          baskets={shown.map((x) => x.basket)}
          drafts={drafts}
          buyColumn={buyColumnShown(baskets.data ?? [], strategies.data ?? [])}
          onEdit={(basket) => setTarget({ basket })}
          onDelete={setDeleting}
          onDuplicate={duplicate}
        />
      )}
      <BasketDialog target={target} sectors={sectors} onClose={() => setTarget(null)} />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        figure="guest"
        title={t("baskets.page.deleteTitle", { name: deleting?.name ?? "" })}
        description={
          users.length > 0
            ? t("baskets.page.deleteUsed", { names: users.map((x) => x.name).join(", ") })
            : t(erases ? "baskets.page.deleteErases" : "baskets.page.deleteUnused")
        }
        disabled={users.length > 0}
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
