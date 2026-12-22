import { useState } from "react";
import type { ChainKey, Strategy } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ChainLabel } from "@/components/common/chain-icon";
import { FilterChoice, FilterChoices, FilterPanel } from "@/components/common/filter-bar";
import type { FeedType } from "@/hooks/use-activity-feed";
import { chainName, ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useT, type MessageKey } from "@/lib/i18n";

export const ANY = "all";
export const TYPES: { value: FeedType; label: MessageKey }[] = [
  { value: "all", label: "activity.typeAll" },
  { value: "deposit", label: "activity.typeDeposit" },
  { value: "buy", label: "activity.typeBuy" },
  { value: "move", label: "activity.typeMove" },
  { value: "forward", label: "activity.typeForward" },
  { value: "withdraw", label: "activity.typeWithdraw" },
  { value: "failed", label: "activity.typeFailed" },
];

interface Props {
  type: FeedType;
  chain: ChainKey | undefined;
  strategyId: string | undefined;
  strategies: Strategy[];
  /** How many entries match on the server; undefined until it answers. */
  total: number | undefined;
  onChange: (key: "type" | "chain" | "strategy", value: string | null) => void;
  onClear: () => void;
}

/**
 * The feed's filters on the left and the count of what they keep on the right. Three selects of one width from a small tablet
 * up; on a phone one Filters button opens the same choices as a dialog, so the list starts right under the tabs.
 */
export function ActivityFilters(props: Props) {
  const t = useT();
  const { type, chain, strategyId, strategies, total, onChange, onClear } = props;
  const active = (type !== "all" ? 1 : 0) + (chain ? 1 : 0) + (strategyId ? 1 : 0);
  // One strategy gives nothing to choose between; a link that names one still shows it.
  const byStrategy = strategies.length > 1 || Boolean(strategyId);
  // With nothing at all the empty state speaks; a zero after filtering is worth saying.
  const count =
    total === undefined || (total === 0 && active === 0) ? null : (
      <span className="text-sm text-muted-foreground tabular-nums">{t.plural("activity.count", total)}</span>
    );

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
      <div className="sm:hidden">
        <PhoneFilters {...props} active={active} byStrategy={byStrategy} />
      </div>
      <fieldset className="hidden min-w-0 flex-wrap items-center gap-2 sm:flex">
        <legend className="sr-only">{t("activity.filter")}</legend>
        <Select value={type} onValueChange={(v) => onChange("type", v)}>
          <SelectTrigger className="w-44" aria-label={t("activity.type")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {TYPES.map((ty) => (
                <SelectItem key={ty.value} value={ty.value}>
                  {t(ty.label)}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <Select value={chain ?? ANY} onValueChange={(v) => onChange("chain", v)}>
          <SelectTrigger className="w-44" aria-label={t("wallets.chainLabel")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value={ANY}>{t("tokens.filters.allChains")}</SelectItem>
              {ORDERED_CHAIN_KEYS.map((k) => (
                <SelectItem key={k} value={k}>
                  <ChainLabel chain={k} short />
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        {byStrategy && (
          <Select value={strategyId ?? ANY} onValueChange={(v) => onChange("strategy", v)}>
            <SelectTrigger className="w-44" aria-label={t("activity.strategy")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={ANY}>{t("home.brief.all")}</SelectItem>
                {strategies.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        )}
        {active > 0 && (
          <Button variant="ghost" onClick={onClear}>
            {t("filterBar.reset")}
          </Button>
        )}
      </fieldset>
      {count}
    </div>
  );
}

function PhoneFilters({ type, chain, strategyId, strategies, total, onChange, onClear, active, byStrategy }: Props & { active: number; byStrategy: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <FilterPanel
      title={t("activity.filter")}
      count={active}
      open={open}
      onOpenChange={setOpen}
      onReset={onClear}
      footer={
        <Button className="flex-1 tabular-nums" onClick={() => setOpen(false)}>
          {total === undefined ? t("activity.filters.showResults") : t.plural("activity.filters.show", total)}
        </Button>
      }
    >
      <FilterChoices title={t("activity.type")} value={type} onChange={(v) => onChange("type", v)}>
        {TYPES.map((ty) => (
          <FilterChoice key={ty.value} value={ty.value}>
            {t(ty.label)}
          </FilterChoice>
        ))}
      </FilterChoices>
      <FilterChoices title={t("wallets.chainLabel")} value={chain ?? ANY} onChange={(v) => onChange("chain", v)}>
        <FilterChoice value={ANY}>{t("tokens.filters.allChains")}</FilterChoice>
        {ORDERED_CHAIN_KEYS.map((k) => (
          <FilterChoice key={k} value={k}>
            {chainName(k)}
          </FilterChoice>
        ))}
      </FilterChoices>
      {byStrategy && (
        <FilterChoices title={t("activity.strategy")} value={strategyId ?? ANY} onChange={(v) => onChange("strategy", v)}>
          <FilterChoice value={ANY}>{t("home.brief.all")}</FilterChoice>
          {strategies.map((s) => (
            <FilterChoice key={s.id} value={s.id} className="max-w-full justify-start truncate">
              {s.name}
            </FilterChoice>
          ))}
        </FilterChoices>
      )}
    </FilterPanel>
  );
}
