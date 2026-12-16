import { useState, type ReactNode } from "react";
import type { Basket, ChainKey, Wallet } from "@diversify/shared";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useT } from "@/lib/i18n";
import type { DraftErrors, StrategyDraft } from "./strategy-draft";
import { AdvancedSettings } from "./advanced-settings";
import { sectionMarks, type FormSection } from "./settings-form-model";
import { StepAllocation } from "./step-allocation";
import type { StockContext } from "./step-costs";
import { StepDestination } from "./step-destination";
import { STEP_CARD } from "./step-section";
import { StepSource } from "./step-source";
import { StepSpeed } from "./step-speed";
import { sectionId, StrategyFormNav } from "./strategy-form-nav";
import { autoStrategyName } from "./strategy-summary";
import { describedBy, Heading, SettingRow } from "./strategy-ui";
import { SummaryCard } from "./summary-card";

interface Props {
  draft: StrategyDraft;
  /** What the form is compared with for the "edited" marks: the saved strategy, or the form as it opened. */
  baseline: StrategyDraft;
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
  /** A row above the form about its draft (restored, older, changed in another tab). */
  notice?: ReactNode;
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The settings of a strategy as cards: name, deposits, what to buy, when, network fee, where the tokens go and the collapsed
 * Advanced rows. A list of the groups, with marks for edits and errors, sits beside the form on wide screens (with the plain-words
 * summary under it) and above it on narrow ones. A saved strategy is switched on and off from its header.
 */
export function StrategyFields({
  draft,
  baseline,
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
  notice,
}: Props) {
  const t = useT();
  const wide = useMediaQuery("(min-width: 64rem)");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const wallet = wallets.find((w) => w.id === draft.walletId);
  const marks = sectionMarks(draft, baseline, errors);

  const jump = (section: FormSection) => {
    if (section === "advanced") setAdvancedOpen(true);
    const el = document.getElementById(sectionId(section));
    el?.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" });
    el?.focus({ preventScroll: true });
  };

  const summary = (
    <section aria-label={t("strategies.summary.label")} className="flex flex-col gap-2 rounded-2xl border bg-card p-4">
      <Heading>{t("strategies.summary.label")}</Heading>
      <SummaryCard draft={draft} wallet={wallet} chain={chain} baskets={baskets} />
    </section>
  );

  return (
    <div className="lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:items-start lg:gap-6">
      {/* Sticky only where the list and the summary fit beside the form; on a short screen they scroll with it. */}
      {wide && (
        <aside className="flex flex-col gap-4 [@media(min-height:50rem)]:sticky [@media(min-height:50rem)]:top-0">
          <StrategyFormNav marks={marks} orientation="vertical" onJump={jump} />
          {summary}
        </aside>
      )}
      <div className="flex min-w-0 flex-col gap-4">
        {!wide && (
          <StrategyFormNav
            marks={marks}
            orientation="horizontal"
            onJump={jump}
            className="sticky -top-5 z-10 -mx-4 -mt-5 border-b bg-popover/95 px-4 py-2 backdrop-blur-sm sm:-mx-6 sm:px-6"
          />
        )}
        {notice}
        <section id={sectionId("name")} tabIndex={-1} aria-label={t("strategies.advanced.name")} className={STEP_CARD}>
          <SettingRow id="s-name" label={t("strategies.advanced.name")} help={t("strategies.settings.nameHelp")} error={errors.name} layout="stack">
            <Input
              id="s-name"
              size="xl"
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
        <AdvancedSettings
          draft={draft}
          errors={errors}
          chain={chain}
          baskets={baskets}
          stocks={stocks}
          open={advancedOpen}
          onOpenChange={setAdvancedOpen}
          onChange={onChange}
        />
        {!wide && summary}
        {canChooseAddress && (
          <section className="rounded-2xl border bg-card p-4 sm:p-5">
            <SettingRow
              id="s-enabled"
              label={t("strategies.fields.startCollecting")}
              help={t("strategies.settings.startHelp")}
              controlClassName="sm:flex sm:justify-end"
            >
              <Switch id="s-enabled" checked={draft.enabled} onCheckedChange={(enabled) => onChange({ enabled })} aria-describedby="s-enabled-help" />
            </SettingRow>
          </section>
        )}
      </div>
    </div>
  );
}
