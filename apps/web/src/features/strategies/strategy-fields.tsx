import type { Basket, ChainKey, Wallet } from "@diversify/shared";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/lib/i18n";
import type { DraftErrors, StrategyDraft } from "./strategy-draft";
import { AdvancedSettings } from "./advanced-settings";
import { StepAllocation } from "./step-allocation";
import type { StockContext } from "./step-costs";
import { StepDestination } from "./step-destination";
import { StepSource } from "./step-source";
import { StepSpeed } from "./step-speed";
import { autoStrategyName } from "./strategy-summary";
import { describedBy, Heading, SettingRow } from "./strategy-ui";
import { SummaryCard } from "./summary-card";

interface Props {
  draft: StrategyDraft;
  errors: DraftErrors;
  wallets: Wallet[];
  baskets: Basket[];
  chain: ChainKey | undefined;
  otherPercent: number;
  stocks: StockContext;
  /** Address choices: only a new strategy can start on a fresh address. It also decides its own start state here. */
  canChooseAddress: boolean;
  canDeriveAddress: boolean;
  newAddressChains: ChainKey[];
  gasTopUp: boolean;
  onChange: (patch: Partial<StrategyDraft>) => void;
}

/**
 * The settings of a strategy as cards: name, deposits, what to buy, when, network fee, where the tokens go, the
 * collapsed Advanced rows, and the plain-words summary. A saved strategy is switched on and off from its header.
 */
export function StrategyFields({
  draft,
  errors,
  wallets,
  baskets,
  chain,
  otherPercent,
  stocks,
  canChooseAddress,
  canDeriveAddress,
  newAddressChains,
  gasTopUp,
  onChange,
}: Props) {
  const t = useT();
  const wallet = wallets.find((w) => w.id === draft.walletId);
  return (
    <div className="flex flex-col gap-4">
      <section className="rounded-2xl border bg-card p-4 sm:p-5">
        <SettingRow id="s-name" label={t("strategies.advanced.name")} help={t("strategies.settings.nameHelp")} error={errors.name} layout="stack">
          <Input
            id="s-name"
            value={draft.name}
            maxLength={80}
            onChange={(e) => onChange({ name: e.target.value })}
            placeholder={autoStrategyName(draft, baskets)}
            aria-invalid={Boolean(errors.name)}
            aria-describedby={describedBy("s-name", Boolean(errors.name), true)}
            autoComplete="off"
          />
        </SettingRow>
      </section>
      <StepSource
        draft={draft}
        errors={errors}
        chain={chain}
        wallets={wallets}
        otherPercent={otherPercent}
        canChooseAddress={canChooseAddress}
        canDeriveAddress={canDeriveAddress}
        chains={newAddressChains}
        gasTopUp={gasTopUp}
        onChange={onChange}
      />
      <StepAllocation draft={draft} errors={errors} chain={chain} baskets={baskets} onChange={onChange} />
      <StepSpeed draft={draft} onChange={onChange} />
      <StepDestination chain={chain} draft={draft} errors={errors} onChange={onChange} />
      <AdvancedSettings draft={draft} errors={errors} chain={chain} baskets={baskets} stocks={stocks} onChange={onChange} />
      <section aria-label={t("strategies.summary.label")} className="flex flex-col gap-3 rounded-2xl border bg-card p-4 sm:p-5">
        <Heading>{t("strategies.summary.label")}</Heading>
        <SummaryCard draft={draft} wallet={wallet} chain={chain} baskets={baskets} />
        {canChooseAddress && (
          <SettingRow
            id="s-enabled"
            label={t("strategies.fields.startCollecting")}
            help={t("strategies.settings.startHelp")}
            className="border-t pt-4"
            controlClassName="sm:flex sm:justify-end"
          >
            <Switch id="s-enabled" checked={draft.enabled} onCheckedChange={(enabled) => onChange({ enabled })} aria-describedby="s-enabled-help" />
          </SettingRow>
        )}
      </section>
    </div>
  );
}
