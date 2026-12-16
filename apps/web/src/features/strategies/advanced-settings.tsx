import { useEffect, useState, type ReactNode } from "react";
import { ChevronDownIcon, RotateCcwIcon } from "lucide-react";
import { Collapsible } from "radix-ui";
import type { Basket, ChainKey } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { HelpLink } from "@/features/help/help-link";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { batchSummary, costsSummary, limitsSummary, protectionSummary, scheduleSummary, stocksSummary, venueSummary } from "./advanced-summary";
import { BatchFields } from "./step-allocation";
import { CostFields, LimitFields, ProtectionFields, StockFields, VenueFields, type StockContext } from "./step-costs";
import { DeliveryFields } from "./step-destination";
import { ScheduleFields } from "./step-schedule";
import { baselineOf, customizedKeys, DETAIL_FIELDS, detailKeys, type DetailKey } from "./details-model";
import type { DraftErrors, StrategyDraft } from "./strategy-draft";
import { detectFee, FEE_ORDER, feeBlurb, feeLabel, feePatch, type FeeId } from "./speed-presets";
import { sectionId } from "./strategy-form-nav";
import { SettingRow } from "./strategy-ui";

/** Height in, the same out; nothing moves under reduced motion. */
const DISCLOSE = "overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down motion-reduce:animate-none";

/** The network fee level: the gas each buy pays. Picking one also sets its fee limit and slippage unless those were tuned. */
function FeeLevelField({ draft, onChange }: { draft: StrategyDraft; onChange: (patch: Partial<StrategyDraft>) => void }) {
  const t = useT();
  const tuned = detectFee(draft) === "custom";
  return (
    <SettingRow label={<span id="fee-level-label">{t("strategies.fee.label")}</span>} help={feeBlurb(draft.feeLevel)} layout="stack">
      <SegmentedControl
        role="radiogroup"
        aria-labelledby="fee-level-label"
        value={draft.feeLevel}
        onValueChange={(id) => onChange(tuned ? { feeLevel: id as FeeId } : feePatch(id as FeeId))}
        className="w-full sm:w-fit"
      >
        {FEE_ORDER.map((id) => (
          <SegmentedControlItem key={id} value={id} className="sm:min-w-24">
            {feeLabel(id)}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </SettingRow>
  );
}

interface RowProps {
  id: string;
  title: string;
  summary: string;
  open: boolean;
  invalid: boolean;
  changed: boolean;
  onOpenChange: (open: boolean) => void;
  onReset: () => void;
  children: ReactNode;
}

/** A row of the details list: the name, its current value in one line, and the fields when opened. */
function DetailRow({ id, title, summary, open, invalid, changed, onOpenChange, onReset, children }: RowProps) {
  const t = useT();
  return (
    <Collapsible.Root id={id} tabIndex={-1} open={open} onOpenChange={onOpenChange} className="group/row scroll-mt-4 outline-none">
      <Collapsible.Trigger asChild>
        <button
          type="button"
          className="flex min-h-13 w-full items-center gap-3 px-4 py-2.5 text-left outline-none transition-colors hover:bg-muted/50 focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset sm:px-6"
        >
          <span className="shrink-0 text-sm font-medium">{title}</span>
          {changed && !invalid && (
            <span className="shrink-0">
              <span aria-hidden="true" className="block size-1.5 rounded-full bg-primary" />
              <span className="sr-only">{t("strategies.settings.changedRow")}</span>
            </span>
          )}
          <span className={cn("ml-auto min-w-0 truncate text-right text-sm tabular-nums", invalid ? "font-medium text-destructive" : "text-muted-foreground")}>
            {invalid ? t("strategies.advanced.needsAttention") : summary}
          </span>
          <ChevronDownIcon
            className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[state=open]/row:rotate-180 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </button>
      </Collapsible.Trigger>
      <Collapsible.Content className={DISCLOSE}>
        <div className="flex flex-col gap-5 px-4 pt-1 pb-5 sm:px-6">
          {children}
          {changed && (
            <div className="flex justify-end">
              <Button type="button" variant="ghost" size="sm" onClick={onReset}>
                <RotateCcwIcon data-icon="inline-start" />
                {t("strategies.settings.reset")}
              </Button>
            </div>
          )}
        </div>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}

interface Props {
  draft: StrategyDraft;
  errors: DraftErrors;
  chain: ChainKey | undefined;
  baskets: Basket[];
  stocks: StockContext;
  /** Whether the list is open: the summary rail opens it (and one of its rows) when it jumps here. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A row to open, asked for by the rail or by When to buy; `seq` makes the same row askable twice. */
  request: { key: DetailKey; seq: number } | null;
  onChange: (patch: Partial<StrategyDraft>) => void;
}

/** The id of a detail row's element, which the rail and When to buy scroll to. The fee row stands for the fee group. */
export const detailRowId = (key: DetailKey) => (key === "costs" ? sectionId("fee") : `strategy-detail-${key}`);

/**
 * Everything that is not one of the four decisions, as one list: each row names a setting group and its current value, and opens
 * in place. A dot marks what differs from the defaults; an error opens the list and its row.
 */
export function AdvancedSettings({ draft, errors, chain, stocks, open, onOpenChange, request, onChange }: Props) {
  const t = useT();
  const [openRows, setOpenRows] = useState<DetailKey[]>([]);
  const keys = detailKeys(draft, stocks.hasStocks);
  const changedKeys = customizedKeys(draft, stocks.hasStocks);
  const baseline = baselineOf(draft);

  const rows: Record<DetailKey, { title: string; summary: string; body: ReactNode }> = {
    costs: {
      title: t("strategies.advanced.costs"),
      summary: costsSummary(draft),
      body: (
        <>
          <FeeLevelField draft={draft} onChange={onChange} />
          <CostFields draft={draft} errors={errors} chain={chain} onChange={onChange} />
        </>
      ),
    },
    delivery: {
      title: t("strategies.destination.delivery.title"),
      summary: t(`strategies.destination.delivery.${draft.delivery}`),
      body: <DeliveryFields draft={draft} onChange={onChange} />,
    },
    schedule: {
      title: t("strategies.advanced.schedule"),
      summary: scheduleSummary(draft),
      body: <ScheduleFields draft={draft} errors={errors} onChange={onChange} />,
    },
    batch: { title: t("strategies.advanced.batch"), summary: batchSummary(draft), body: <BatchFields draft={draft} errors={errors} onChange={onChange} /> },
    protection: {
      title: t("strategies.advanced.protection"),
      summary: protectionSummary(draft),
      body: <ProtectionFields draft={draft} errors={errors} onChange={onChange} />,
    },
    venue: { title: t("strategies.advanced.venue"), summary: venueSummary(draft), body: <VenueFields draft={draft} chain={chain} onChange={onChange} /> },
    stocks: {
      title: t("strategies.advanced.stocks"),
      summary: stocksSummary(draft),
      body: <StockFields draft={draft} errors={errors} stocks={stocks} onChange={onChange} />,
    },
    limits: { title: t("strategies.advanced.limits"), summary: limitsSummary(draft), body: <LimitFields draft={draft} errors={errors} onChange={onChange} /> },
  };

  // A validation error inside a closed row opens the list and the row, so it is never hidden.
  const failing = keys.filter((k) => DETAIL_FIELDS[k].some((f) => errors[f]));
  const failingKey = failing.join();
  useEffect(() => {
    if (!failingKey) return;
    onOpenChange(true);
    setOpenRows((list) => [...new Set([...list, ...(failingKey.split(",") as DetailKey[])])]);
  }, [failingKey, onOpenChange]);

  // The rail or When to buy asked for a row: open it (the list opens with it).
  useEffect(() => {
    if (!request) return;
    onOpenChange(true);
    setOpenRows((list) => (list.includes(request.key) ? list : [...list, request.key]));
  }, [request, onOpenChange]);

  const reset = (fields: (keyof StrategyDraft)[]) => onChange(Object.fromEntries(fields.map((f) => [f, baseline[f]])) as Partial<StrategyDraft>);

  return (
    <Collapsible.Root
      id={sectionId("advanced")}
      tabIndex={-1}
      open={open}
      onOpenChange={onOpenChange}
      className="group/adv scroll-mt-4 overflow-hidden rounded-2xl border bg-card outline-none"
    >
      <Collapsible.Trigger asChild>
        <button
          type="button"
          className="flex min-h-16 w-full items-center gap-3 px-4 py-4 text-left outline-none transition-colors hover:bg-muted/40 focus-visible:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset sm:px-6"
        >
          <span className="text-base leading-snug font-semibold">{t("strategies.advanced.title")}</span>
          <span className="ml-auto min-w-0 truncate text-sm text-muted-foreground">
            {changedKeys.length > 0 ? t("strategies.settings.changedCount", { count: changedKeys.length }) : t("strategies.settings.defaults")}
          </span>
          <ChevronDownIcon
            className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[state=open]/adv:rotate-180 motion-reduce:transition-none"
            aria-hidden="true"
          />
        </button>
      </Collapsible.Trigger>
      <Collapsible.Content className={DISCLOSE}>
        <div className="flex flex-col divide-y border-t">
          {keys.map((key) => (
            <DetailRow
              key={key}
              id={detailRowId(key)}
              title={rows[key].title}
              summary={rows[key].summary}
              open={openRows.includes(key)}
              invalid={failing.includes(key)}
              changed={changedKeys.includes(key)}
              onOpenChange={(next) => setOpenRows((list) => (next ? [...list, key] : list.filter((k) => k !== key)))}
              onReset={() => reset(DETAIL_FIELDS[key].filter((f) => f !== "feeLevel"))}
            >
              {rows[key].body}
            </DetailRow>
          ))}
          <div className="px-4 py-3.5 sm:px-6">
            <HelpLink topic="strategy-settings" label="help.aboutSettings" />
          </div>
        </div>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
