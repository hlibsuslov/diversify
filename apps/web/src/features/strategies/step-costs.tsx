import type { ChainKey, DexId, PricingPolicy } from "@diversify/shared";
import { CHAINS, PRICING_POLICIES } from "@diversify/shared";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useBuyFee } from "@/hooks/use-wallets";
import { dexName } from "@/lib/chains";
import { formatPriceUsd, formatUsd } from "@/lib/format";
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

/**
 * The smallest buy the fee limit allows: one buy's network fee over the limit, the fee of what the strategy pays with (a
 * token's includes its approval). Null until both are known.
 */
function useSmallestBuy(draft: StrategyDraft, chain: ChainKey | undefined): { amountUsd: number; feeUsd: number } | null {
  const fee = useBuyFee(chain, draft.addressMode === "existing" ? draft.walletId || undefined : undefined);
  const paysWithToken = draft.triggerMode === "any" || draft.triggerTokens.length > 0;
  const feeUsd = fee.data?.[paysWithToken ? "token" : "native"][draft.feeLevel] ?? null;
  const pct = Number(draft.maxFeePct);
  if (feeUsd === null || !Number.isFinite(pct) || pct <= 0) return null;
  return { amountUsd: feeUsd / (pct / 100), feeUsd };
}

/** Network fees: when the pot should wait instead of paying. The fee level itself is the "Network fee" choice. */
export function CostFields({ draft, errors, chain, onChange }: Props & { chain: ChainKey | undefined }) {
  const t = useT();
  const smallest = useSmallestBuy(draft, chain);
  return (
    <>
      <PercentField
        id="s-max-fee"
        label={t("strategies.costs.maxFee")}
        term="maxFeePct"
        help={
          <>
            {t("strategies.help.maxFee")}
            {smallest && (
              <span className="mt-1 block text-foreground">
                {t("strategies.costs.smallestBuy", {
                  amount: formatUsd(smallest.amountUsd),
                  // Cents hide a fee below ten cents ($0.024 is not "$0.02"): those keep their digits.
                  fee: smallest.feeUsd >= 0.1 ? formatUsd(smallest.feeUsd) : formatPriceUsd(smallest.feeUsd),
                })}
              </span>
            )}
          </>
        }
        value={draft.maxFeePct}
        error={errors.maxFeePct}
        onChange={(maxFeePct) => onChange({ maxFeePct })}
      />
      <SettingRow id="s-fee-policy" label={t("strategies.costs.feePolicy")} help={t(`strategies.costs.feePolicyHelp.${draft.feePolicy}`)}>
        <Select value={draft.feePolicy} onValueChange={(feePolicy) => onChange({ feePolicy: feePolicy as StrategyDraft["feePolicy"] })}>
          <SelectTrigger id="s-fee-policy" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {(["individual", "portfolio", "hybrid"] as const).map((p) => (
                <SelectItem key={p} value={p}>
                  {t(`strategies.costs.feePolicyOption.${p}`)}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </SettingRow>
      {draft.feePolicy !== "individual" && (
        <PercentField
          id="s-leg-fee"
          label={t("strategies.costs.maxLegFee")}
          help={t("strategies.costs.maxLegFeeHelp")}
          placeholder={draft.feePolicy === "portfolio" ? String(Math.min(50, Number(draft.maxFeePct) * 3) || "") : undefined}
          value={draft.maxLegFeePct}
          error={errors.maxLegFeePct}
          onChange={(maxLegFeePct) => onChange({ maxLegFeePct })}
        />
      )}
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
      <SettingRow id="s-stock-policy" label={t("strategies.costs.policy")} help={t(`strategies.policy.${draft.pricingPolicy}.help`)}>
        <Select value={draft.pricingPolicy} onValueChange={(pricingPolicy) => onChange({ pricingPolicy: pricingPolicy as PricingPolicy })}>
          <SelectTrigger id="s-stock-policy" className="w-full" aria-describedby="s-stock-policy-help">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {PRICING_POLICIES.map((policy) => (
                <SelectItem key={policy} value={policy}>
                  {t(`strategies.policy.${policy}.name`)}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </SettingRow>
      {draft.pricingPolicy === "EXTENDED_HOURS" && <p className="text-xs text-muted-foreground">{t("strategies.policy.extendedNote")}</p>}
      {draft.pricingPolicy === "TWENTY_FOUR_SEVEN_VERIFIED" && draft.legacyLastClose && (
        <SettingRow id="s-stock-closed" label={t("strategies.costs.closedMarket")} help={t("strategies.help.closedMarket")}>
          <Select
            value={draft.stockClosedMarket}
            onValueChange={(stockClosedMarket) => onChange({ stockClosedMarket: stockClosedMarket as StrategyDraft["stockClosedMarket"] })}
          >
            <SelectTrigger id="s-stock-closed" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="wait">{t("strategies.costs.closedWait")}</SelectItem>
                <SelectItem value="last_close">{t("strategies.costs.closedLastClose")}</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </SettingRow>
      )}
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
      <SettingRow id="s-unavailable" label={t("strategies.costs.unavailable")} help={t("strategies.help.unavailableFunds")}>
        <Select
          value={draft.unavailableFunds}
          onValueChange={(unavailableFunds) => onChange({ unavailableFunds: unavailableFunds as StrategyDraft["unavailableFunds"] })}
        >
          <SelectTrigger id="s-unavailable" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="keep">{t("strategies.costs.unavailableKeep")}</SelectItem>
              <SelectItem value="redistribute">{t("strategies.costs.unavailableRedistribute")}</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </SettingRow>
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
