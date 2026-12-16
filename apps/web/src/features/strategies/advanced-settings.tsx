import { useEffect, useState, type ReactNode } from "react";
import {
  ArrowLeftRightIcon,
  ChartCandlestickIcon,
  ChevronDownIcon,
  ClockIcon,
  FuelIcon,
  GaugeIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SplitIcon,
  type LucideIcon,
} from "lucide-react";
import { Collapsible } from "radix-ui";
import type { Basket, ChainKey } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { batchSummary, costsSummary, limitsSummary, protectionSummary, scheduleSummary, stocksSummary, venueSummary } from "./advanced-summary";
import { BatchFields } from "./step-allocation";
import { CostFields, LimitFields, ProtectionFields, StockFields, VenueFields, type StockContext } from "./step-costs";
import { ScheduleFields } from "./step-schedule";
import { emptyDraft, type DraftErrors, type StrategyDraft } from "./strategy-draft";
import { detectFee, detectTiming, feePatch, timingPatch } from "./speed-presets";
import { sectionId } from "./strategy-form-nav";
import { IconTile } from "./strategy-ui";

interface Props {
  draft: StrategyDraft;
  errors: DraftErrors;
  chain: ChainKey | undefined;
  baskets: Basket[];
  stocks: StockContext;
  /** Whether the card is open: the section list opens it when it jumps here. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (patch: Partial<StrategyDraft>) => void;
}

interface Section {
  key: string;
  title: string;
  icon: LucideIcon;
  /** Current value in one line. */
  summary: string;
  /** Draft fields that live in this section: an error on any of them opens it, "Reset" puts them back. */
  fields: (keyof StrategyDraft)[];
  body: ReactNode;
}

/**
 * What a field holds when nothing was tuned: the defaults of a new strategy, except that the speed choices the person
 * picked (When to buy, Network fee) count as the baseline for the fields they set.
 */
function baselineOf(draft: StrategyDraft): StrategyDraft {
  const timing = detectTiming(draft);
  const fee = detectFee(draft);
  return { ...emptyDraft(), ...(timing === "custom" ? {} : timingPatch(timing)), ...(fee === "custom" ? {} : feePatch(fee)) };
}

const differs = (a: StrategyDraft, b: StrategyDraft, fields: (keyof StrategyDraft)[]) => fields.some((f) => JSON.stringify(a[f]) !== JSON.stringify(b[f]));

function Row({
  section,
  open,
  invalid,
  changed,
  onOpenChange,
  onReset,
}: {
  section: Section;
  open: boolean;
  invalid: boolean;
  changed: boolean;
  onOpenChange: (open: boolean) => void;
  onReset: () => void;
}) {
  const t = useT();
  const Icon = section.icon;
  return (
    <Collapsible.Root open={open} onOpenChange={onOpenChange} className="group/row">
      <Collapsible.Trigger asChild>
        <button
          type="button"
          className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left outline-none transition-colors hover:bg-muted/50 focus-visible:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset sm:px-5"
        >
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="shrink-0 text-sm font-medium">{section.title}</span>
          {changed && !invalid && (
            <span className="shrink-0">
              <span aria-hidden="true" className="block size-1.5 rounded-full bg-primary" />
              <span className="sr-only">{t("strategies.settings.changedRow")}</span>
            </span>
          )}
          <span className={cn("ml-auto min-w-0 truncate text-sm tabular-nums", invalid ? "font-medium text-destructive" : "text-muted-foreground")}>
            {invalid ? t("strategies.advanced.needsAttention") : section.summary}
          </span>
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/row:rotate-180" aria-hidden="true" />
        </button>
      </Collapsible.Trigger>
      <Collapsible.Content>
        <div className="flex flex-col divide-y px-4 sm:px-5 [&>*]:py-3.5 [&>*:first-child]:pt-1 [&>*:last-child]:pb-4">
          {section.body}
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

/** Every detailed setting as an expandable row with its current value; a dot marks what differs from the default. */
export function AdvancedSettings({ draft, errors, chain, stocks, open, onOpenChange, onChange }: Props) {
  const t = useT();
  const [openRows, setOpenRows] = useState<string[]>([]);

  const sections: Section[] = [
    {
      key: "schedule",
      title: t("strategies.advanced.schedule"),
      icon: ClockIcon,
      summary: scheduleSummary(draft),
      fields: ["scheduleMode", "every", "atUtc", "weekday", "thresholdUsd"],
      body: <ScheduleFields draft={draft} errors={errors} onChange={onChange} />,
    },
    {
      key: "batch",
      title: t("strategies.advanced.batch"),
      icon: SplitIcon,
      summary: batchSummary(draft),
      fields: ["catchUpBps", "maxAssetsPerBuy"],
      body: <BatchFields draft={draft} errors={errors} onChange={onChange} />,
    },
    {
      key: "costs",
      title: t("strategies.advanced.costs"),
      icon: FuelIcon,
      summary: costsSummary(draft),
      fields: ["maxFeePct", "minBatchUsd"],
      body: <CostFields draft={draft} errors={errors} chain={chain} onChange={onChange} />,
    },
    {
      key: "protection",
      title: t("strategies.advanced.protection"),
      icon: ShieldCheckIcon,
      summary: protectionSummary(draft),
      fields: ["slippagePct", "maxImpactPct", "minLiquidityUsd"],
      body: <ProtectionFields draft={draft} errors={errors} onChange={onChange} />,
    },
    {
      key: "venue",
      title: t("strategies.advanced.venue"),
      icon: ArrowLeftRightIcon,
      summary: venueSummary(draft),
      fields: ["dex"],
      body: <VenueFields draft={draft} chain={chain} onChange={onChange} />,
    },
    ...(stocks.hasStocks
      ? [
          {
            key: "stocks",
            title: t("strategies.advanced.stocks"),
            icon: ChartCandlestickIcon,
            summary: stocksSummary(draft),
            fields: ["pricingPolicy", "stockPremium", "stockClosedMarket"] as (keyof StrategyDraft)[],
            body: <StockFields draft={draft} errors={errors} stocks={stocks} onChange={onChange} />,
          },
        ]
      : []),
    {
      key: "limits",
      title: t("strategies.advanced.limits"),
      icon: GaugeIcon,
      summary: limitsSummary(draft),
      fields: ["minDepositUsd", "dailyCapUsd", "minTradeUsd", "maxTradeUsd", "unavailableFunds"],
      body: <LimitFields draft={draft} errors={errors} onChange={onChange} />,
    },
  ];

  const baseline = baselineOf(draft);
  const changedKeys = sections.filter((s) => differs(draft, baseline, s.fields)).map((s) => s.key);

  // A validation error inside a collapsed row opens the card and the row, so it is never hidden.
  const failing = sections.filter((s) => s.fields.some((f) => errors[f])).map((s) => s.key);
  const failingKey = failing.join();
  useEffect(() => {
    if (!failingKey) return;
    onOpenChange(true);
    setOpenRows((rows) => [...new Set([...rows, ...failingKey.split(",")])]);
  }, [failingKey, onOpenChange]);

  const reset = (fields: (keyof StrategyDraft)[]) => onChange(Object.fromEntries(fields.map((f) => [f, baseline[f]])) as Partial<StrategyDraft>);

  return (
    <Collapsible.Root
      id={sectionId("advanced")}
      tabIndex={-1}
      open={open}
      onOpenChange={onOpenChange}
      className="scroll-mt-16 overflow-hidden rounded-2xl border bg-card outline-none lg:scroll-mt-2"
    >
      <Collapsible.Trigger asChild>
        <button
          type="button"
          className="group/adv flex w-full items-center gap-3 p-4 text-left outline-none transition-colors hover:bg-muted/40 focus-visible:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset sm:p-5"
        >
          <IconTile icon={SlidersHorizontalIcon} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base leading-snug font-semibold">
              {t("strategies.advanced.title")}
              {changedKeys.length > 0 && <Badge variant="info">{t("strategies.settings.changedCount", { count: changedKeys.length })}</Badge>}
            </span>
            <span className="text-sm text-muted-foreground">{t("strategies.settings.advancedDesc")}</span>
          </span>
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/adv:rotate-180" aria-hidden="true" />
        </button>
      </Collapsible.Trigger>
      <Collapsible.Content>
        <div className="flex flex-col divide-y border-t">
          {sections.map((s) => (
            <Row
              key={s.key}
              section={s}
              open={openRows.includes(s.key)}
              invalid={failing.includes(s.key)}
              changed={changedKeys.includes(s.key)}
              onOpenChange={(next) => setOpenRows((rows) => (next ? [...rows, s.key] : rows.filter((k) => k !== s.key)))}
              onReset={() => reset(s.fields)}
            />
          ))}
        </div>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
