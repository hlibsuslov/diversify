import { useMemo } from "react";
import { CheckIcon } from "lucide-react";
import { RadioGroup } from "radix-ui";
import type { PolicyBuyMode, PricingPolicy, ReferenceCoverage, StockWait } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useMarketClock } from "@/hooks/use-market";
import { normalizeDecimal } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  isRecommendedPolicy,
  livePremium,
  nextBuyOf,
  nextBuyShort,
  nextBuyText,
  POLICY_ORDER,
  premiumExample,
  SAFEST_POLICIES,
  type NextBuy,
} from "./policy-model";
import { nowOnSchedule, SCHEDULE, scheduleOf } from "./policy-schedule";
import type { DraftErrors, StrategyDraft } from "./strategy-draft";
import { PercentField } from "./step-fields";
import { Decision } from "./step-section";
import { sectionId } from "./strategy-form-nav";
import { SettingRow } from "./strategy-ui";

/** What the selected basket(s) contain: drives the tokenized-stocks section. */
export interface StockContext {
  hasStocks: boolean;
  mixed: boolean;
}

interface CardProps {
  policy: PricingPolicy;
  next: NextBuy | null;
  coverage: ReferenceCoverage | null;
  /** Where the market is now on the strip, 0..1. */
  marker: number;
  /** Still waiting for the market status: the strip and the time are placeholders. */
  pending: boolean;
  now: Date;
}

const FILL: Record<PolicyBuyMode, string> = {
  reference: "bg-primary",
  // Stripes: it buys, but at the DEX price (no share price to check against).
  dex: "bg-[repeating-linear-gradient(135deg,var(--color-primary)_0_3px,transparent_3px_6px)] opacity-70",
  waits: "bg-foreground/10",
};

/** What a policy does across a day and a weekend, as coloured parts of one strip (see policy-schedule.ts), with the market's "now". */
function ScheduleStrip({ policy, coverage, marker }: { policy: PricingPolicy; coverage: ReferenceCoverage; marker: number }) {
  return (
    <span aria-hidden="true" className="relative flex h-2.5 w-full gap-0.5">
      {scheduleOf(policy, coverage).map((s) => (
        <span
          key={s.phase}
          data-phase={s.phase}
          data-mode={s.mode}
          style={{ flexGrow: s.width }}
          className={cn("h-full basis-0 first:rounded-l-full last:ml-1.5 last:rounded-r-full", s.phase === "closed" && "rounded-l-full", FILL[s.mode])}
        />
      ))}
      <span className="absolute -top-1 -bottom-1 w-0.5 rounded-full bg-foreground" style={{ left: `calc(${(marker * 100).toFixed(2)}% - 1px)` }} />
    </span>
  );
}

/**
 * One pricing policy of the radio group: its name and badge, the time its next stock buy could run, and a strip that shows when it
 * buys and against which price. What it does in words stays for screen readers (and as the strip's legend says it once for all).
 */
function PolicyCard({ policy, next, coverage, marker, pending, now }: CardProps) {
  const t = useT();
  const key = `stock-policy-${policy}`;
  return (
    <RadioGroup.Item
      value={policy}
      id={key}
      aria-labelledby={`${key}-name`}
      aria-describedby={`${key}-about`}
      className="group/policy flex w-full min-w-0 flex-col gap-2.5 rounded-xl border bg-background px-3.5 py-3 text-left outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/60 data-[state=checked]:border-primary data-[state=checked]:bg-primary/5 data-[state=checked]:ring-1 data-[state=checked]:ring-primary dark:data-[state=checked]:bg-primary/15"
    >
      <span className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="flex size-4 shrink-0 items-center justify-center rounded-full border group-data-[state=checked]/policy:border-primary group-data-[state=checked]/policy:bg-primary">
          <RadioGroup.Indicator>
            <CheckIcon className="size-3 text-primary-foreground" aria-hidden="true" />
          </RadioGroup.Indicator>
        </span>
        <span id={`${key}-name`} className="min-w-0 text-sm leading-snug font-medium">
          {t(`strategies.policy.${policy}.name`)}
        </span>
        {isRecommendedPolicy(policy) && <Badge variant="info">{t("strategies.stockPolicy.recommended")}</Badge>}
        {SAFEST_POLICIES.has(policy) && <Badge variant="neutral">{t("strategies.stockPolicy.safest")}</Badge>}
        <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
          {pending ? (
            <Skeleton className="h-3.5 w-16" />
          ) : (
            next && <span className={cn(next.now && "font-medium text-foreground")}>{nextBuyShort(next, now)}</span>
          )}
        </span>
      </span>
      {coverage ? <ScheduleStrip policy={policy} coverage={coverage} marker={marker} /> : <Skeleton className="h-2.5 w-full" />}
      <span id={`${key}-about`} className="sr-only">
        {t(`strategies.policy.${policy}.when`)} {t(`strategies.policy.${policy}.price`)} {next ? nextBuyText(next, now) : ""}
      </span>
    </RadioGroup.Item>
  );
}

/** The strip's scale and legend, once above the cards: the parts of the day, and what the fills mean. */
function ScheduleKey() {
  const t = useT();
  return (
    <div aria-hidden="true" className="flex flex-col gap-1.5 px-3.5 text-[11px] leading-none text-muted-foreground">
      <span className="flex w-full gap-0.5">
        {SCHEDULE.map((s) => (
          <span key={s.phase} style={{ flexGrow: s.hours }} className="basis-0 truncate last:ml-1.5">
            {t(`strategies.stockPolicy.scale.${s.phase}`)}
          </span>
        ))}
      </span>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {(["reference", "dex", "waits"] as const).map((mode) => (
          <span key={mode} className="flex items-center gap-1">
            <span className={cn("h-2 w-3.5 rounded-full", FILL[mode])} />
            {t(`strategies.stockPolicy.legend.${mode}`)}
          </span>
        ))}
        <span className="flex items-center gap-1">
          <span className="h-3 w-0.5 rounded-full bg-foreground" />
          {t("strategies.stockPolicy.legend.now")}
        </span>
      </span>
    </div>
  );
}

/** The percent in a field as a number; null for blank or text that is not one. */
function percentOf(text: string): number | null {
  if (text.trim() === "") return null;
  const n = Number(normalizeDecimal(text));
  return Number.isFinite(n) ? n : null;
}

interface Props {
  draft: StrategyDraft;
  errors: DraftErrors;
  stocks: StockContext;
  /** Why the saved strategy's stocks wait right now; a new strategy has none. */
  waits: readonly StockWait[];
  onChange: (patch: Partial<StrategyDraft>) => void;
}

/**
 * When and at what price this strategy's tokenized stocks are bought, as a decision of its own: the policies as cards with the
 * time of the next possible buy under each, then the premium limit with an example, and the optional guard against the last close.
 */
export function StepStocks({ draft, errors, stocks, waits, onChange }: Props) {
  const t = useT();
  const clock = useMarketClock();
  const minute = Math.floor(clock.now.getTime() / 60_000);
  const { coverage } = clock;
  // The calendar search behind "next buy" is worth doing once a minute, not on every tick.
  const nexts = useMemo(
    () => (coverage ? new Map(POLICY_ORDER.map((p) => [p, nextBuyOf(p, new Date(minute * 60_000), coverage)] as const)) : null),
    [minute, coverage],
  );
  const marker = useMemo(() => nowOnSchedule(new Date(minute * 60_000)), [minute]);
  const live = livePremium(waits);

  return (
    <Decision id={sectionId("stocks")} title={t("strategies.stockPolicy.title")}>
      {stocks.mixed && <p className="text-sm text-muted-foreground">{t("strategies.costs.mixed")}</p>}
      <ScheduleKey />
      <RadioGroup.Root
        value={draft.pricingPolicy}
        onValueChange={(pricingPolicy) => onChange({ pricingPolicy: pricingPolicy as PricingPolicy })}
        aria-label={t("strategies.stockPolicy.title")}
        className="flex flex-col gap-2"
      >
        {POLICY_ORDER.map((policy) => (
          <PolicyCard
            key={policy}
            policy={policy}
            next={nexts?.get(policy) ?? null}
            coverage={coverage}
            marker={marker}
            pending={clock.pending}
            now={clock.now}
          />
        ))}
      </RadioGroup.Root>
      {draft.pricingPolicy === "EXTENDED_HOURS" && <p className="text-xs text-muted-foreground">{t("strategies.policy.extendedNote")}</p>}
      <div className="flex flex-col gap-5 border-t pt-5">
        <PercentField
          id="s-stock-premium"
          label={t("strategies.costs.premium")}
          help={
            <>
              {t("strategies.help.stockPremium")}
              <span className="mt-1 block text-foreground">{premiumExample(live, percentOf(draft.stockPremium))}</span>
            </>
          }
          placeholder={t("strategies.fields.noLimit")}
          value={draft.stockPremium}
          error={errors.stockPremium}
          onChange={(stockPremium) => onChange({ stockPremium })}
        />
        {draft.pricingPolicy === "ANY_TIME_DEX" && (
          <PercentField
            id="s-stock-last-close"
            label={t("strategies.stockPolicy.lastClose")}
            help={t("strategies.stockPolicy.lastCloseHelp")}
            placeholder={t("strategies.stockPolicy.off")}
            value={draft.stockLastClosePremium}
            error={errors.stockLastClosePremium}
            onChange={(stockLastClosePremium) => onChange({ stockLastClosePremium })}
          />
        )}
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
      </div>
    </Decision>
  );
}
