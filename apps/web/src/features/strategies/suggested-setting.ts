import { addressFamily, ChainKey, FIX_SETTINGS, FixSetting, fixSettingsOf, fixValueText, suggestionAllowed } from "@diversify/shared";
import { bpsToPct } from "@/lib/format";
import type { MessageKey } from "@/lib/i18n";
import type { StrategyDraft } from "./strategy-draft";
import type { StrategySettingsSection } from "./strategy-settings-panels";

/** Where each setting a suggestion may open lives in the form. Only limits: a link never prefills a wallet or a destination. */
const PLACES = {
  slippageBps: ["slippagePct", "protection", "s-slippage", "strategies.costs.slippage"],
  maxPriceImpactBps: ["maxImpactPct", "protection", "s-impact", "strategies.costs.maxImpact"],
  minLiquidityUsd: ["minLiquidityUsd", "protection", "s-min-liq", "strategies.costs.minPool"],
  maxFeePct: ["maxFeePct", "costs", "s-max-fee", "strategies.costs.maxFee"],
  maxTradeUsd: ["maxTradeUsd", "limits", "s-max-trade", "strategies.costs.maxSwap"],
  minTradeUsd: ["minTradeUsd", "limits", "s-min-trade", "strategies.costs.minSwap"],
  dailyCapUsd: ["dailyCapUsd", "limits", "s-daily", "strategies.costs.dailyCap"],
  "stockRules.maxPremiumPct": ["stockPremium", "timing", "s-stock-premium", "strategies.costs.premium"],
  "stockRules.maxLastClosePremiumPct": ["stockLastClosePremium", "timing", "s-stock-last-close", "strategies.stockPolicy.lastClose"],
  retryMinutes: ["retryMinutes", "protection", "s-retry", "strategies.costs.retryMinutes"],
  protectionMode: ["slippagePct", "protection", null, "strategies.protection.label"],
  pricingPolicy: ["pricingPolicy", "timing", null, "strategies.stockPolicy.title"],
} as const satisfies Record<FixSetting, readonly [keyof StrategyDraft, StrategySettingsSection, string | null, MessageKey]>;

export interface SuggestedSetting {
  section: StrategySettingsSection;
  /** The field to focus, when it is a single one. */
  fieldId: string | null;
  label: MessageKey;
  draftField: keyof StrategyDraft;
  /** What the form is prefilled with; null when the link only opens the setting. */
  value: string | null;
  text: string | null;
  /** The limit as it is saved now; null when there is none. */
  from: string | null;
  /** The chain the strategy needs a delivery address on, before any of its baskets buys there. */
  deliverOn?: ChainKey;
}

/**
 * ?set=<setting>&value=<number in the API's unit>; anything else opens nothing. A link can come from anywhere, so a value no suggestion
 * would name (suggestionAllowed) only opens the setting.
 */
export function suggestedSetting(params: URLSearchParams, strategy: Parameters<typeof fixSettingsOf>[0]): SuggestedSetting | null {
  const field = FixSetting.safeParse(params.get("set"));
  if (!field.success) return null;
  const [draftField, section, fieldId, label] = PLACES[field.data];
  const unit = FIX_SETTINGS[field.data];
  const current = fixSettingsOf(strategy)[field.data] ?? null;
  const raw = params.get("value");
  const value = raw !== null && /^\d{1,9}(\.\d{1,4})?$/.test(raw) && suggestionAllowed(field.data, Number(raw), current) ? Number(raw) : null;
  return {
    section,
    fieldId,
    label,
    draftField,
    value: value === null ? null : String(unit === "bps" ? bpsToPct(value) : value),
    text: value === null ? null : fixValueText(value, unit),
    from: current === null ? null : fixValueText(current, unit),
  };
}

/** Opens a strategy's settings on the address it sends to on a chain. */
export const deliveryLink = (strategyId: string, chain: ChainKey): string => `/strategies?${new URLSearchParams({ edit: strategyId, deliver: chain })}`;

/** ?deliver=<chain>: which address is asked for, never which one it should be. */
export function deliverySetting(params: URLSearchParams): SuggestedSetting | null {
  const chain = ChainKey.safeParse(params.get("deliver")).data;
  const family = chain && addressFamily(chain);
  if (!chain || !family) return null;
  return {
    section: "destination",
    fieldId: `s-forward-${family}`,
    label: "strategies.destination.title",
    draftField: family === "evm" ? "forwardEvm" : "forwardSolana",
    value: null,
    text: null,
    from: null,
    deliverOn: chain,
  };
}
