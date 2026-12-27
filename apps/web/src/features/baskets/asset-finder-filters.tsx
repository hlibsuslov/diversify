import { type ReactNode, useState } from "react";
import type { AssetFacets, ChainKey } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { FilterChoice, FilterChoices, FilterPanel, FilterSection } from "@/components/common/filter-bar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { issuerName } from "@/lib/stocks";
import { type FinderFilters, type FinderSort, filterCount, NO_FILTERS } from "./asset-finder-state";

/** Steps of what one buy may cost, %. Half a percent is where a cost stops being comfortable (liquidity.ts). */
const COST_STEPS = [0.25, 0.5, 1];
const SORTS = {
  default: null,
  name: { by: "name", desc: false },
  nameDesc: { by: "name", desc: true },
  cost: { by: "cost", desc: false },
  costDesc: { by: "cost", desc: true },
} as const;
type SortName = keyof typeof SORTS;

function CheckRow({ checked, onToggle, count, children }: { checked: boolean; onToggle: () => void; count?: number; children: ReactNode }) {
  return (
    <Label className="min-h-8 cursor-pointer gap-2.5 font-normal whitespace-nowrap pointer-coarse:min-h-11">
      <Checkbox checked={checked} onCheckedChange={onToggle} />
      <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
      {count !== undefined && <span className="text-xs text-muted-foreground tabular-nums">{count}</span>}
    </Label>
  );
}

const toggled = <T,>(list: readonly T[], x: T): T[] => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);

interface FinderFilterPanelProps {
  filters: FinderFilters;
  sort: FinderSort | null;
  /** What the category and the search have; undefined while it is not known. */
  facets: AssetFacets | undefined;
  total: number | undefined;
  onFilters: (f: FinderFilters) => void;
  onSort: (s: FinderSort | null) => void;
}

/** Networks, issuers, what can be bought now, its cost, and the order. */
export function FinderFilterPanel({ filters, sort, facets, total, onFilters, onSort }: FinderFilterPanelProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const set = (next: Partial<FinderFilters>) => onFilters({ ...filters, ...next });
  // A choice that the category has nothing of stays in the list: it still filters, so it can be taken off.
  const chains = [
    ...(facets?.chains ?? []),
    ...filters.chains.filter((c) => !facets?.chains.some((x) => x.chain === c)).map((chain: ChainKey) => ({ chain, count: 0 })),
  ];
  const issuers = [
    ...(facets?.issuers ?? []),
    ...filters.issuers.filter((i) => !facets?.issuers.some((x) => x.issuer === i)).map((issuer) => ({ issuer, count: 0 })),
  ];
  const sorted = (Object.keys(SORTS) as SortName[]).find((k) => SORTS[k]?.by === sort?.by && SORTS[k]?.desc === sort?.desc) ?? "default";

  return (
    <FilterPanel
      title={t("filterBar.button")}
      align="end"
      count={filterCount(filters)}
      open={open}
      onOpenChange={setOpen}
      onReset={() => onFilters(NO_FILTERS)}
      footer={
        <Button className="w-full" onClick={() => setOpen(false)}>
          {total === undefined ? t("common.done") : t.plural("baskets.finder.filters.show", total)}
        </Button>
      }
    >
      {chains.length > 0 && (
        <FilterSection title={t("baskets.finder.col.network")}>
          <div className="grid grid-cols-2 gap-x-4 sm:gap-x-6">
            {chains.map(({ chain, count }) => (
              <CheckRow key={chain} count={count} checked={filters.chains.includes(chain)} onToggle={() => set({ chains: toggled(filters.chains, chain) })}>
                <ChainIcon chain={chain} size={16} />
                {chainShortName(chain)}
              </CheckRow>
            ))}
          </div>
        </FilterSection>
      )}
      {issuers.length > 0 && (
        <FilterSection title={t("baskets.finder.col.issuer")}>
          <div className="grid grid-cols-2 gap-x-4 sm:gap-x-6">
            {issuers.map(({ issuer, count }) => (
              <CheckRow
                key={issuer}
                count={count}
                checked={filters.issuers.includes(issuer)}
                onToggle={() => set({ issuers: toggled(filters.issuers, issuer) })}
              >
                {issuerName(issuer)}
              </CheckRow>
            ))}
          </div>
        </FilterSection>
      )}
      <FilterSection title={t("baskets.finder.filters.buy")}>
        <CheckRow checked={filters.buyable} onToggle={() => set({ buyable: !filters.buyable })}>
          {t("baskets.finder.filters.buyable")}
        </CheckRow>
        <FilterChoices
          title={t("baskets.finder.col.cost")}
          value={String(filters.maxCostPct ?? "any")}
          onChange={(v) => set({ maxCostPct: v === "any" ? null : Number(v) })}
        >
          <FilterChoice value="any">{t("baskets.finder.filters.any")}</FilterChoice>
          {COST_STEPS.map((pct) => (
            <FilterChoice key={pct} value={String(pct)}>
              ≤ {formatPct(pct)}
            </FilterChoice>
          ))}
        </FilterChoices>
      </FilterSection>
      <FilterSection title={t("baskets.finder.filters.sort")}>
        <FilterChoices title={t("baskets.finder.filters.order")} value={sorted} onChange={(v) => onSort(SORTS[v as SortName])}>
          {(Object.keys(SORTS) as SortName[]).map((k) => (
            <FilterChoice key={k} value={k}>
              {t(`baskets.finder.filters.sorts.${k}`)}
            </FilterChoice>
          ))}
        </FilterChoices>
      </FilterSection>
    </FilterPanel>
  );
}
