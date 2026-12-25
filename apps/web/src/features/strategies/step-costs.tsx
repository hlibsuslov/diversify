import type { ChainKey, DexId, ProtectionMode } from "@diversify/shared";
import { CHAINS, MAX_GAS_WAIT_HOURS, PROTECTION_MODES } from "@diversify/shared";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useBuyFee } from "@/hooks/use-wallets";
import { dexName } from "@/lib/chains";
import { formatPriceUsd, formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import type { DraftErrors, StrategyDraft } from "./strategy-draft";
import { IntField, PercentField, UsdField } from "./step-fields";
import { modeOfDraft, modePatch } from "./protection-mode";
import type { StockContext } from "./step-stocks";
import { SettingRow } from "./strategy-ui";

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
      <SettingRow
        id="s-gas-wait"
        label={t("strategies.costs.gasWait")}
        help={t("strategies.costs.gasWaitHelp", { hours: draft.gasWaitHours || MAX_GAS_WAIT_HOURS })}
        controlClassName="sm:justify-self-end"
      >
        <Switch
          id="s-gas-wait"
          checked={draft.gasWaitHours > 0}
          onCheckedChange={(on) => onChange({ gasWaitHours: on ? MAX_GAS_WAIT_HOURS : 0 })}
          aria-describedby="s-gas-wait-help"
        />
      </SettingRow>
    </>
  );
}

/**
 * The limits that decide whether a buy goes through: a mode fills them in, a number changed by hand makes them the owner's own. The fee
 * limit and the stock premium are the same fields as in their own sections, shown here because a mode sets them.
 */
export function ProtectionFields({ draft, errors, stocks, chain, onChange }: Props & { stocks: StockContext; chain: ChainKey | undefined }) {
  const t = useT();
  const context = { stocks: stocks.hasStocks, chain: chain ?? null };
  const mode = modeOfDraft(draft, context);
  return (
    <>
      <SettingRow
        label={<span id="protection-mode-label">{t("strategies.protection.label")}</span>}
        help={t(`strategies.protection.help.${mode ?? "custom"}`)}
        layout="stack"
      >
        <SegmentedControl
          aria-labelledby="protection-mode-label"
          value={mode ?? ""}
          onValueChange={(id) => onChange(modePatch(id as ProtectionMode, context))}
          width="full"
          className="sm:w-fit"
        >
          {PROTECTION_MODES.map((id) => (
            <SegmentedControlItem key={id} value={id}>
              {t(`strategies.protection.mode.${id}`)}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </SettingRow>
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
      <PercentField
        id="s-protection-fee"
        label={t("strategies.costs.maxFee")}
        term="maxFeePct"
        help={t("strategies.help.maxFee")}
        value={draft.maxFeePct}
        error={errors.maxFeePct}
        onChange={(maxFeePct) => onChange({ maxFeePct })}
      />
      {stocks.hasStocks && (
        <PercentField
          id="s-protection-premium"
          label={t("strategies.costs.premium")}
          help={t("strategies.help.stockPremium")}
          placeholder={t("strategies.fields.noLimit")}
          value={draft.stockPremium}
          error={errors.stockPremium}
          onChange={(stockPremium) => onChange({ stockPremium })}
        />
      )}
      <IntField
        id="s-retry"
        label={t("strategies.costs.retryMinutes")}
        help={t("strategies.help.retryMinutes")}
        value={draft.retryMinutes}
        error={errors.retryMinutes}
        onChange={(retryMinutes) => onChange({ retryMinutes })}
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
