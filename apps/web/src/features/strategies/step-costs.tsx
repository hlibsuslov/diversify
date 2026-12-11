import type { ChainKey, DexId } from "@diversify/shared";
import { CHAINS } from "@diversify/shared";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { dexName } from "@/lib/chains";
import { useT } from "@/lib/i18n";
import type { DraftErrors, StrategyDraft } from "./strategy-draft";
import { PercentField, UsdField } from "./step-fields";
import { SettingRow } from "./strategy-ui";

/** What the selected basket(s) contain: drives the tokenized-stocks section. */
export interface StockContext {
  hasStocks: boolean;
  mixed: boolean;
}

interface Props {
  draft: StrategyDraft;
  errors: DraftErrors;
  onChange: (patch: Partial<StrategyDraft>) => void;
}

/** Network fees: when the pot should wait instead of paying. The fee level itself is the "Network fee" choice. */
export function CostFields({ draft, errors, onChange }: Props) {
  const t = useT();
  return (
    <>
      <PercentField
        id="s-max-fee"
        label={t("strategies.costs.maxFee")}
        term="maxFeePct"
        help={t("strategies.help.maxFee")}
        value={draft.maxFeePct}
        error={errors.maxFeePct}
        onChange={(maxFeePct) => onChange({ maxFeePct })}
      />
      <UsdField
        id="s-min-batch"
        label={t("strategies.costs.minBatch")}
        term="minBatch"
        help={t("strategies.help.minBatch")}
        value={draft.minBatchUsd}
        error={errors.minBatchUsd}
        onChange={(minBatchUsd) => onChange({ minBatchUsd })}
      />
    </>
  );
}

/** Limits on the price paid per swap. */
export function ProtectionFields({ draft, errors, onChange }: Props) {
  const t = useT();
  return (
    <>
      <PercentField
        id="s-slippage"
        label={t("strategies.costs.slippage")}
        term="slippage"
        help={t("strategies.help.slippage")}
        value={draft.slippagePct}
        error={errors.slippagePct}
        onChange={(slippagePct) => onChange({ slippagePct })}
      />
      <PercentField
        id="s-impact"
        label={t("strategies.costs.maxImpact")}
        term="priceImpact"
        help={t("strategies.help.maxImpact")}
        value={draft.maxImpactPct}
        error={errors.maxImpactPct}
        onChange={(maxImpactPct) => onChange({ maxImpactPct })}
      />
      <UsdField
        id="s-min-liq"
        label={t("strategies.costs.minPool")}
        term="liquidity"
        help={t("strategies.help.minPool")}
        value={draft.minLiquidityUsd}
        error={errors.minLiquidityUsd}
        onChange={(minLiquidityUsd) => onChange({ minLiquidityUsd })}
      />
    </>
  );
}

/** Which DEX executes the swaps. */
export function VenueFields({ draft, chain, onChange }: Pick<Props, "draft" | "onChange"> & { chain: ChainKey | undefined }) {
  const t = useT();
  const dexes: DexId[] = chain ? CHAINS[chain].dexes : [];
  return (
    <SettingRow id="s-dex" label={t("strategies.costs.dex")} help={t("strategies.help.dex")}>
      <Select value={draft.dex} onValueChange={(dex) => onChange({ dex: dex as StrategyDraft["dex"] })}>
        <SelectTrigger id="s-dex" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value="auto">{t("strategies.costs.autoDex")}</SelectItem>
            {dexes.map((d) => (
              <SelectItem key={d} value={d}>
                {dexName(d)}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </SettingRow>
  );
}

/** Rules for tokenized-stock buys. */
export function StockFields({ draft, errors, stocks, onChange }: Props & { stocks: StockContext }) {
  const t = useT();
  return (
    <>
      {stocks.mixed && <p className="text-xs text-muted-foreground">{t("strategies.costs.mixed")}</p>}
      <SettingRow id="s-stock-hours" label={t("strategies.costs.hours")} help={t("strategies.help.stockHours")}>
        <Select value={draft.stockHours} onValueChange={(stockHours) => onChange({ stockHours: stockHours as StrategyDraft["stockHours"] })}>
          <SelectTrigger id="s-stock-hours" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="market_hours">{t("strategies.costs.usOnly")}</SelectItem>
              <SelectItem value="any">{t("strategies.costs.anyTime")}</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </SettingRow>
      <PercentField
        id="s-stock-premium"
        label={t("strategies.costs.premium")}
        help={t("strategies.help.stockPremium")}
        placeholder={t("strategies.fields.noLimit")}
        value={draft.stockPremium}
        error={errors.stockPremium}
        onChange={(stockPremium) => onChange({ stockPremium })}
      />
    </>
  );
}

/** Optional dollar limits; blank means none. */
export function LimitFields({ draft, errors, onChange }: Props) {
  const t = useT();
  return (
    <>
      <UsdField
        id="s-min-deposit"
        label={t("strategies.costs.minDeposit")}
        help={t("strategies.help.minDeposit")}
        value={draft.minDepositUsd}
        error={errors.minDepositUsd}
        onChange={(minDepositUsd) => onChange({ minDepositUsd })}
      />
      <UsdField
        id="s-daily"
        label={t("strategies.costs.dailyCap")}
        help={t("strategies.help.dailyCap")}
        value={draft.dailyCapUsd}
        error={errors.dailyCapUsd}
        onChange={(dailyCapUsd) => onChange({ dailyCapUsd })}
      />
      <UsdField
        id="s-min-trade"
        label={t("strategies.costs.minSwap")}
        help={t("strategies.help.minSwap")}
        value={draft.minTradeUsd}
        error={errors.minTradeUsd}
        onChange={(minTradeUsd) => onChange({ minTradeUsd })}
      />
      <UsdField
        id="s-max-trade"
        label={t("strategies.costs.maxSwap")}
        help={t("strategies.help.maxSwap")}
        value={draft.maxTradeUsd}
        error={errors.maxTradeUsd}
        onChange={(maxTradeUsd) => onChange({ maxTradeUsd })}
      />
    </>
  );
}
