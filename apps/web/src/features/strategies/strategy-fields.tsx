import { useState, type ReactNode } from "react";
import type { Basket, ChainKey, StockWait, Wallet } from "@diversify/shared";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useAddressBook } from "@/hooks/use-address-book";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useT } from "@/lib/i18n";
import type { DraftErrors, StrategyDraft } from "./strategy-draft";
import { AdvancedSettings, detailRowId } from "./advanced-settings";
import { customizedKeys, type DetailKey } from "./details-model";
import { FORM_SECTIONS, sectionMarks, type FormSection } from "./settings-form-model";
import { StepAllocation } from "./step-allocation";
import { StepDestination } from "./step-destination";
import { StepSource } from "./step-source";
import { StepStocks, type StockContext } from "./step-stocks";
import { StepTiming } from "./step-speed";
import { sectionId, StrategySummaryNav } from "./strategy-form-nav";
import { autoStrategyName, summaryValues } from "./strategy-summary";
import { SettingRow } from "./strategy-ui";

export interface StrategyFieldsProps {
  draft: StrategyDraft;
  /** What the form is compared with for the "edited" marks: the saved strategy, or the form as it opened. */
  baseline: StrategyDraft;
  errors: DraftErrors;
  wallets: Wallet[];
  baskets: Basket[];
  chain: ChainKey | undefined;
  otherPercent: number;
  stocks: StockContext;
  /** Why the saved strategy's stocks wait now (none for a new strategy): the premium limit's example uses its numbers. */
  stockWaits?: readonly StockWait[];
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

/** Groups that live in the details list: jumping to one opens the list and that row. */
const DETAIL_OF: Partial<Record<FormSection, DetailKey>> = { fee: "costs" };

export function StrategyNameField({ draft, baskets, errors, onChange }: Pick<StrategyFieldsProps, "draft" | "baskets" | "errors" | "onChange">) {
  const t = useT();
  return (
    <SettingRow id="s-name" label={t("strategies.advanced.name")} error={errors.name} layout="stack">
      <Input
        id="s-name"
        size="xl"
        value={draft.name}
        maxLength={80}
        onChange={(e) => onChange({ name: e.target.value })}
        placeholder={autoStrategyName(draft, baskets)}
        aria-invalid={Boolean(errors.name)}
        aria-describedby={errors.name ? "s-name-error" : undefined}
        autoComplete="off"
      />
    </SettingRow>
  );
}

/**
 * The strategy settings, in two tiers. The four decisions that move money (deposits, what to buy, when, where purchases go)
 * share one surface as plain controls, with a fifth, when to buy stocks, while a basket holds one; everything else is one list
 * of rows with their current values, opened on demand.
 * The summary rail reads the strategy back group by group, marks edits and errors and jumps to them: beside the form on wide
 * screens, under it on narrow ones. A saved strategy is switched on and off from its header.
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
  stockWaits = [],
  canChooseAddress,
  canDeriveAddress,
  newAddressChains,
  gasTopUp,
  onChange,
  notice,
}: StrategyFieldsProps) {
  const t = useT();
  const wide = useMediaQuery("(min-width: 64rem)");
  const book = useAddressBook();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [request, setRequest] = useState<{ key: DetailKey; seq: number } | null>(null);
  const marks = sectionMarks(draft, baseline, errors);
  const values = summaryValues(draft, {
    chain,
    wallet: wallets.find((w) => w.id === draft.walletId),
    baskets,
    book: book.data ?? [],
    customized: customizedKeys(draft).length,
  });

  /** Scroll to an element once a row it sits in had a moment to open. */
  const reveal = (id: string, wait: number) =>
    window.setTimeout(() => {
      const el = document.getElementById(id);
      el?.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" });
      el?.focus({ preventScroll: true });
    }, wait);

  const openDetail = (key: DetailKey) => {
    setRequest((r) => ({ key, seq: (r?.seq ?? 0) + 1 }));
    reveal(detailRowId(key), 60);
  };

  const jump = (section: FormSection) => {
    const detail = DETAIL_OF[section];
    if (detail) return openDetail(detail);
    if (section === "advanced") setAdvancedOpen(true);
    reveal(sectionId(section), 0);
  };

  const sections = FORM_SECTIONS.filter((s) => s !== "stocks" || stocks.hasStocks);
  const summary = <StrategySummaryNav sections={sections} marks={marks} values={values} onJump={jump} />;

  return (
    <div className="lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:items-start lg:gap-6">
      {/* Sticky only where the rail fits beside the form; on a short screen it scrolls with it. */}
      {wide && <aside className="[@media(min-height:46rem)]:sticky [@media(min-height:46rem)]:top-0">{summary}</aside>}
      <div className="flex min-w-0 flex-col gap-4">
        {notice}
        <div className="flex flex-col divide-y rounded-2xl border bg-card">
          <section id={sectionId("name")} tabIndex={-1} aria-label={t("strategies.advanced.name")} className="scroll-mt-4 px-4 pt-5 pb-5 outline-none sm:px-6">
            <StrategyNameField draft={draft} baskets={baskets} errors={errors} onChange={onChange} />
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
          <StepTiming draft={draft} onChange={onChange} onCustomize={() => openDetail("schedule")} />
          {stocks.hasStocks && <StepStocks draft={draft} errors={errors} stocks={stocks} waits={stockWaits} onChange={onChange} />}
          <StepDestination chain={chain} draft={draft} errors={errors} onChange={onChange} />
          {canChooseAddress && (
            <div className="flex items-center justify-between gap-4 px-4 py-4 sm:px-6">
              <FieldLabel htmlFor="s-enabled">{t("strategies.fields.startCollecting")}</FieldLabel>
              <Switch id="s-enabled" checked={draft.enabled} onCheckedChange={(enabled) => onChange({ enabled })} />
            </div>
          )}
        </div>
        <AdvancedSettings
          draft={draft}
          errors={errors}
          chain={chain}
          baskets={baskets}
          open={advancedOpen}
          onOpenChange={setAdvancedOpen}
          request={request}
          onChange={onChange}
        />
        {!wide && summary}
      </div>
    </div>
  );
}
